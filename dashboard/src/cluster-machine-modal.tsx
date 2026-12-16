import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { PlatformApi } from './api'
import { accountPoolStrategyLabels } from './account-sync-contract'
import type { AccountPool } from './account-sync-contract'
import { DeviceIcon } from './device-icon'
import { subscriptionProviderLabels } from './device-resource-contract'
import type { DeviceProfile, SubscriptionProvider } from './device-resource-contract'
import { FormField } from './form-controls'
import { HarnessIcon } from './harness-icon'
import { K8sEnvEditor, envMapToRows, normalizeEnvRows, validateAndBuildEnvMap } from './k8s-env-editor'
import type { K8sEnvRow } from './k8s-env-editor'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type {
  ClusterImagePullPolicy,
  ClusterMachineConfig,
  ClusterWorkspaceStorage,
  ClusterWorkspaceStorageAccessMode,
  Machine,
} from './types'
import { Button, DiscardConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

const NONE_OPTION = '__none__'
const CLUSTER_POOL_PROVIDERS: readonly SubscriptionProvider[] = ['codex', 'antigravity', 'claude', 'pi']

export type ClusterMachineDraft = {
  name: string
  description: string
  deviceResourceId: string
  namespace: string
  image: string
  imagePullPolicy: ClusterImagePullPolicy
  controllerUrl: string
  envRows: K8sEnvRow[]
  minReplicas: string
  maxReplicas: string
  idleTtlSeconds: string
  workspaceStorage: ClusterWorkspaceStorage
  workspaceStorageAccessMode: ClusterWorkspaceStorageAccessMode
  existingPvcName: string
  storageClassName: string
  storageSizeGiB: string
  accountPoolIds: Record<string, string>
}

function createInitialDraft(apiOrigin: string, machine?: Machine): ClusterMachineDraft {
  const cfg = machine?.clusterConfig
  return {
    name: machine?.name ?? '',
    description: machine?.description ?? '',
    deviceResourceId: cfg?.deviceResourceId ?? '',
    namespace: cfg?.namespace ?? 'ai-builder-agents',
    image: cfg?.image ?? '127.0.0.1:30500/ai-builder-agent-worker:latest',
    imagePullPolicy: cfg?.imagePullPolicy ?? 'IfNotPresent',
    controllerUrl: cfg?.controllerUrl ?? (apiOrigin || window.location.origin),
    envRows: envMapToRows(cfg?.env),
    minReplicas: String(cfg?.minReplicas ?? 0),
    maxReplicas: String(cfg?.maxReplicas ?? 4),
    idleTtlSeconds: String(cfg?.idleTtlSeconds ?? 600),
    workspaceStorage: cfg?.workspaceStorage ?? 'platform',
    workspaceStorageAccessMode: cfg?.workspaceStorageAccessMode ?? (cfg?.workspaceStorage === 'pvc' && cfg.maxReplicas > 1 ? 'rwx' : 'rwo'),
    existingPvcName: cfg?.existingPvcName ?? '',
    storageClassName: cfg?.storageClassName ?? '',
    storageSizeGiB: String(cfg?.storageSizeGiB ?? 40),
    accountPoolIds: { ...(cfg?.accountPoolIds ?? {}) },
  }
}

export function isClusterDraftDirty(current: ClusterMachineDraft, initial: ClusterMachineDraft): boolean {
  const normPools = (map: Record<string, string>) =>
    JSON.stringify(Object.entries(map).filter(([, value]) => Boolean(value)).sort(([a], [b]) => a.localeCompare(b)))
  return (
    current.name !== initial.name ||
    current.description !== initial.description ||
    current.deviceResourceId !== initial.deviceResourceId ||
    current.namespace !== initial.namespace ||
    current.image !== initial.image ||
    current.imagePullPolicy !== initial.imagePullPolicy ||
    current.controllerUrl !== initial.controllerUrl ||
    normalizeEnvRows(current.envRows) !== normalizeEnvRows(initial.envRows) ||
    current.minReplicas !== initial.minReplicas ||
    current.maxReplicas !== initial.maxReplicas ||
    current.idleTtlSeconds !== initial.idleTtlSeconds ||
    current.workspaceStorage !== initial.workspaceStorage ||
    current.workspaceStorageAccessMode !== initial.workspaceStorageAccessMode ||
    current.existingPvcName !== initial.existingPvcName ||
    current.storageClassName !== initial.storageClassName ||
    current.storageSizeGiB !== initial.storageSizeGiB ||
    normPools(current.accountPoolIds) !== normPools(initial.accountPoolIds)
  )
}

type ClusterMachineFormProps = {
  api: PlatformApi
  mode: 'create' | 'edit'
  machine?: Machine
  onSaved: (machine: Machine) => void
  onCancel: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

export function ClusterMachineForm({
  api,
  mode,
  machine,
  onSaved,
  onCancel,
  onDirtyChange,
  onBusyChange,
}: ClusterMachineFormProps) {
  const toast = useToast()
  const formId = useId()
  const [initialDraft, setInitialDraft] = useState<ClusterMachineDraft>(() => createInitialDraft(api.origin, machine))
  const [draft, setDraft] = useState<ClusterMachineDraft>(() => createInitialDraft(api.origin, machine))
  const [kubeDevices, setKubeDevices] = useState<DeviceProfile[]>([])
  const [accountPools, setAccountPools] = useState<AccountPool[]>([])
  const [loadingDeps, setLoadingDeps] = useState(true)
  const [depsError, setDepsError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitControllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const dirty = isClusterDraftDirty(draft, initialDraft)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      submitControllerRef.current?.abort()
    }
  }, [])

  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  useEffect(() => {
    const controller = new AbortController()
    const expectedIdentity = api.identityKey
    setLoadingDeps(true)
    setDepsError(null)
    if (mode === 'create' && typeof api.systemSettings === 'function') {
      void api.systemSettings(controller.signal)
        .then(res => {
          const defaultWorkerImage = res.settings.nodeUpdate.defaultWorkerImage.trim()
          if (!defaultWorkerImage || controller.signal.aborted || !mountedRef.current || api.identityKey !== expectedIdentity) return
          const patchImage = (prev: ClusterMachineDraft): ClusterMachineDraft =>
            prev.image === '127.0.0.1:30500/ai-builder-agent-worker:latest' ? { ...prev, image: defaultWorkerImage } : prev
          setInitialDraft(patchImage)
          setDraft(patchImage)
        })
        .catch(() => {})
    }
    void Promise.all([
      api.deviceResources(controller.signal).then(res => res.entries.filter(item => item.type === 'kubernetes')),
      api.accountPools(controller.signal).then(res => res.accountPools).catch(() => [] as AccountPool[]),
    ])
      .then(([devices, pools]) => {
        if (controller.signal.aborted || !mountedRef.current || api.identityKey !== expectedIdentity) return
        setKubeDevices(devices)
        setAccountPools(pools)
        if (mode === 'create' && devices.length > 0) {
          const first = devices[0]
          const patchDevice = (prev: ClusterMachineDraft): ClusterMachineDraft =>
            prev.deviceResourceId ? prev : {
              ...prev,
              deviceResourceId: first.id,
              ...(first.namespace ? { namespace: first.namespace } : {}),
            }
          setInitialDraft(patchDevice)
          setDraft(patchDevice)
        }
      })
      .catch(caught => {
        if (!controller.signal.aborted && mountedRef.current && api.identityKey === expectedIdentity) {
          setDepsError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && mountedRef.current && api.identityKey === expectedIdentity) {
          setLoadingDeps(false)
        }
      })
    return () => controller.abort()
  }, [api, mode])

  const deviceOptions: ChoiceOption<string>[] = useMemo(() => {
    const list: ChoiceOption<string>[] = kubeDevices.map(dev => ({
      value: dev.id,
      label: dev.name,
      description: [dev.endpoint, dev.namespace ? `ns: ${dev.namespace}` : null].filter(Boolean).join(' · '),
      icon: <DeviceIcon type="kubernetes" size={14} />,
    }))
    if (draft.deviceResourceId && !kubeDevices.some(dev => dev.id === draft.deviceResourceId)) {
      list.push({
        value: draft.deviceResourceId,
        label: draft.deviceResourceId,
        description: '已关联 Kubernetes 设备',
        icon: <DeviceIcon type="kubernetes" size={14} />,
      })
    }
    return list
  }, [draft.deviceResourceId, kubeDevices])

  const poolProviderRows = useMemo(() => {
    const grouped = new Map<string, AccountPool[]>()
    for (const provider of CLUSTER_POOL_PROVIDERS) {
      grouped.set(provider, [])
    }
    for (const pool of accountPools) {
      const list = grouped.get(pool.provider) ?? []
      list.push(pool)
      grouped.set(pool.provider, list)
    }
    for (const [provider, poolId] of Object.entries(draft.accountPoolIds)) {
      if (poolId && !grouped.has(provider)) grouped.set(provider, [])
    }
    return [...grouped.entries()].map(([provider, list]) => ({
      provider,
      label: subscriptionProviderLabels[provider as SubscriptionProvider] ?? provider,
      pools: list,
    }))
  }, [accountPools, draft.accountPoolIds])

  const hasAnyPool = accountPools.length > 0 || Object.values(draft.accountPoolIds).some(Boolean)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = draft.name.trim()
    if (!trimmedName) {
      setError('请输入集群节点名称。')
      return
    }
    if (!draft.deviceResourceId.trim()) {
      setError('请选择关联的 Kubernetes 集群设备资源。')
      return
    }
    const trimmedNs = draft.namespace.trim()
    if (!trimmedNs) {
      setError('请输入目标 Namespace。')
      return
    }
    const trimmedImage = draft.image.trim()
    if (!trimmedImage) {
      setError('请输入 Worker 容器镜像地址。')
      return
    }
    const trimmedControllerUrl = draft.controllerUrl.trim()
    try {
      const parsedUrl = new URL(trimmedControllerUrl)
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        setError('Controller 回连地址须使用 http:// 或 https:// 协议。')
        return
      }
    } catch {
      setError('请输入有效的 Controller 回连地址（如 https://controller.example.com:24000）。')
      return
    }
    const { env, error: envError } = validateAndBuildEnvMap(draft.envRows)
    if (envError) {
      setError(envError)
      return
    }
    const minReplicas = Number.parseInt(draft.minReplicas.trim(), 10)
    const maxReplicas = Number.parseInt(draft.maxReplicas.trim(), 10)
    const idleTtlSeconds = Number.parseInt(draft.idleTtlSeconds.trim(), 10)
    if (!Number.isSafeInteger(minReplicas) || minReplicas < 0 || minReplicas > 32) {
      setError('最小常驻 Pod 须为 0 至 32 之间的整数。')
      return
    }
    if (!Number.isSafeInteger(maxReplicas) || maxReplicas < 1 || maxReplicas > 64) {
      setError('最大并发 Pod 须为 1 至 64 之间的整数。')
      return
    }
    if (minReplicas > maxReplicas) {
      setError('最小常驻 Pod 不能大于最大并发 Pod。')
      return
    }
    if (!Number.isSafeInteger(idleTtlSeconds) || idleTtlSeconds < 60 || idleTtlSeconds > 86400) {
      setError('空闲回收时长须为 60 至 86400 秒之间的整数。')
      return
    }
    let storageSizeGiB: number | undefined
    const trimmedExistingPvc = draft.existingPvcName.trim()
    if (draft.workspaceStorage === 'pvc') {
      if (trimmedExistingPvc && !/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(trimmedExistingPvc)) {
        setError('已有 PVC 名称须符合 Kubernetes 资源命名规范（小写字母、数字、连字符或点）。')
        return
      }
      const rawSize = draft.storageSizeGiB.trim()
      if (!trimmedExistingPvc || rawSize) {
        const parsedGiB = Number.parseInt(rawSize, 10)
        if (!Number.isSafeInteger(parsedGiB) || parsedGiB < 1 || parsedGiB > 1024) {
          setError('PVC 容量须为 1 至 1024 GiB 之间的整数。')
          return
        }
        storageSizeGiB = parsedGiB
      }
    }

    const cleanedAccountPoolIds: Record<string, string> = {}
    for (const [provider, poolId] of Object.entries(draft.accountPoolIds)) {
      if (poolId.trim()) cleanedAccountPoolIds[provider] = poolId.trim()
    }

    const clusterConfig: ClusterMachineConfig = {
      deviceResourceId: draft.deviceResourceId.trim(),
      namespace: trimmedNs,
      image: trimmedImage,
      imagePullPolicy: draft.imagePullPolicy,
      controllerUrl: trimmedControllerUrl,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      minReplicas,
      maxReplicas,
      idleTtlSeconds,
      workspaceStorage: draft.workspaceStorage,
      ...(draft.workspaceStorage === 'pvc'
        ? {
            workspaceStorageAccessMode: draft.workspaceStorageAccessMode,
            ...(trimmedExistingPvc ? { existingPvcName: trimmedExistingPvc } : mode === 'edit' ? { existingPvcName: '' } : {}),
            ...(draft.storageClassName.trim()
              ? { storageClassName: draft.storageClassName.trim() }
              : mode === 'edit'
                ? { storageClassName: '' }
                : {}),
            ...(storageSizeGiB !== undefined ? { storageSizeGiB } : {}),
          }
        : {}),
      ...(Object.keys(cleanedAccountPoolIds).length > 0 ? { accountPoolIds: cleanedAccountPoolIds } : {}),
    }

    setBusy(true)
    setError(null)
    submitControllerRef.current?.abort()
    const controller = new AbortController()
    submitControllerRef.current = controller
    const expectedIdentity = api.identityKey
    const isStale = () =>
      controller.signal.aborted ||
      !mountedRef.current ||
      api.identityKey !== expectedIdentity ||
      submitControllerRef.current !== controller

    try {
      const trimmedDesc = draft.description.trim()
      const res = mode === 'create'
        ? await api.createClusterMachine(
            {
              name: trimmedName,
              ...(trimmedDesc ? { description: trimmedDesc } : {}),
              clusterConfig,
            },
            controller.signal,
          )
        : await api.updateClusterMachine(
            machine!.id,
            {
              name: trimmedName,
              description: trimmedDesc,
              clusterConfig: {
                ...clusterConfig,
                env,
                accountPoolIds: cleanedAccountPoolIds,
              },
            },
            controller.signal,
          )
      if (!isStale()) {
        toast.success(mode === 'create' ? `已创建弹性集群「${res.machine.name}」。` : `已更新集群配置「${res.machine.name}」。`)
        onSaved(res.machine)
      }
    } catch (caught) {
      if (!isStale()) {
        setError(errorMessage(caught))
      }
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null
        if (mountedRef.current) setBusy(false)
      }
    }
  }

  return (
    <form className="dialog-body" onSubmit={event => void handleSubmit(event)}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {depsError ? <Notice tone="warning">未能加载 Kubernetes 设备列表：{depsError}</Notice> : null}

      {!loadingDeps && mode === 'create' && kubeDevices.length === 0 && !depsError ? (
        <Notice tone="info">
          当前尚未登记 Kubernetes 设备资源。请先在「设备 -&gt; 添加设备 -&gt; 登记连接设备」中添加 Kubernetes 集群及其 Kubeconfig 凭据，再回来创建弹性集群节点。
        </Notice>
      ) : null}

      <fieldset className="profile-form" disabled={busy}>
        <div className="profile-fields">
          <FormField label="集群节点名称" required htmlFor={`${formId}-name`}>
            <input
              id={`${formId}-name`}
              autoFocus
              maxLength={120}
              placeholder="例如：NAS · k3s 弹性集群"
              value={draft.name}
              onChange={event => {
                setDraft(cur => ({ ...cur, name: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField
            label="关联 Kubernetes 集群"
            required
            hint={mode === 'edit' ? '创建后暂不可更换底层 Kubernetes 集群设备。' : '从个人「设备资源」中选择已登记的 Kubernetes 集群。'}
          >
            <SelectControl
              label="关联 Kubernetes 集群"
              value={draft.deviceResourceId}
              options={deviceOptions}
              disabled={busy || loadingDeps || mode === 'edit' || deviceOptions.length === 0}
              placeholder={loadingDeps ? '正在加载集群列表…' : '选择 Kubernetes 设备'}
              onChange={nextId => {
                const matched = kubeDevices.find(dev => dev.id === nextId)
                setDraft(cur => ({
                  ...cur,
                  deviceResourceId: nextId,
                  ...(mode === 'create' && matched?.namespace ? { namespace: matched.namespace } : {}),
                }))
                setError(null)
              }}
            />
          </FormField>
        </div>

        <div className="profile-fields">
          <FormField label="目标 Namespace" required htmlFor={`${formId}-namespace`}>
            <input
              id={`${formId}-namespace`}
              className="mono"
              maxLength={120}
              placeholder="ai-builder-agents"
              value={draft.namespace}
              onChange={event => {
                setDraft(cur => ({ ...cur, namespace: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField
            label="Controller 回连地址"
            required
            htmlFor={`${formId}-controller-url`}
            hint="Kubernetes 集群内 Worker Pod 访问 Controller 的 HTTP(S) 可达地址，请填写内网 IP 或域名而非 127.0.0.1。"
          >
            <input
              id={`${formId}-controller-url`}
              className="mono"
              placeholder="http://<host>:24000"
              value={draft.controllerUrl}
              onChange={event => {
                setDraft(cur => ({ ...cur, controllerUrl: event.target.value }))
                setError(null)
              }}
            />
          </FormField>
        </div>

        <K8sEnvEditor
          api={api}
          rows={draft.envRows}
          disabled={busy}
          onChange={nextRows => {
            setDraft(cur => ({ ...cur, envRows: nextRows }))
            setError(null)
          }}
        />

        <div className="profile-fields">
          <FormField label="Worker 容器镜像" required htmlFor={`${formId}-image`}>
            <input
              id={`${formId}-image`}
              className="mono"
              maxLength={256}
              placeholder="ai-builder-agent-worker:latest"
              value={draft.image}
              onChange={event => {
                setDraft(cur => ({ ...cur, image: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField label="镜像拉取策略" required>
            <SelectControl
              label="镜像拉取策略"
              value={draft.imagePullPolicy}
              disabled={busy}
              options={[
                { value: 'IfNotPresent', label: 'IfNotPresent（推荐）', description: '优先复用节点本地镜像，离线/k3s 友好' },
                { value: 'Always', label: 'Always', description: '每次拉起 Pod 均从镜像仓库拉取最新版本' },
                { value: 'Never', label: 'Never', description: '仅使用集群节点本地已导入镜像' },
              ]}
              onChange={value => setDraft(cur => ({ ...cur, imagePullPolicy: value as ClusterImagePullPolicy }))}
            />
          </FormField>
        </div>

        <div className="cluster-scale-grid">
          <FormField
            label="最小常驻 Pod (0..32)"
            required
            htmlFor={`${formId}-min`}
            hint="0 表示空闲零开销，有对话或唤醒任务时自动按需拉起。"
          >
            <input
              id={`${formId}-min`}
              type="number"
              min={0}
              max={32}
              value={draft.minReplicas}
              onChange={event => {
                setDraft(cur => ({ ...cur, minReplicas: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField label="最大并发 Pod (1..64)" required htmlFor={`${formId}-max`}>
            <input
              id={`${formId}-max`}
              type="number"
              min={1}
              max={64}
              value={draft.maxReplicas}
              onChange={event => {
                setDraft(cur => ({ ...cur, maxReplicas: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField
            label="空闲回收时长（秒）"
            required
            htmlFor={`${formId}-ttl`}
            hint="无活跃会话持续超过此时长后自动归档并回收多余 Pod（60..86400 秒）。"
          >
            <input
              id={`${formId}-ttl`}
              type="number"
              min={60}
              max={86400}
              value={draft.idleTtlSeconds}
              onChange={event => {
                setDraft(cur => ({ ...cur, idleTtlSeconds: event.target.value }))
                setError(null)
              }}
            />
          </FormField>
        </div>

        <FormField label="会话与工作区持久化" required>
          <div className="account-mode-switch" role="group" aria-label="会话与工作区持久化方式">
            <button
              type="button"
              className="account-mode-card"
              aria-pressed={draft.workspaceStorage === 'platform'}
              onClick={() => setDraft(cur => ({ ...cur, workspaceStorage: 'platform' }))}
            >
              <strong>平台归档持久化（推荐）</strong>
              <span>Pod 缩容销毁后跨新 Pod 自动还原原生会话与未提交代码</span>
            </button>
            <button
              type="button"
              className="account-mode-card"
              aria-pressed={draft.workspaceStorage === 'pvc'}
              onClick={() => setDraft(cur => ({ ...cur, workspaceStorage: 'pvc' }))}
            >
              <strong>Kubernetes PVC 共享持久卷</strong>
              <span>工作区目录直接落盘到集群共享 PVC，支持同节点多 Pod 共享挂载</span>
            </button>
          </div>
        </FormField>

        {draft.workspaceStorage === 'pvc' ? (
          <>
            <div className="profile-fields">
              <FormField
                label="PVC 访问模式"
                required
                hint="单节点 K3s 集群可选 RWO，允许多个同节点 Pod 共享挂载同一块持久卷；跨多节点调度可选 RWX。"
              >
                <SelectControl
                  label="PVC 访问模式"
                  value={draft.workspaceStorageAccessMode}
                  disabled={busy}
                  options={[
                    {
                      value: 'rwo',
                      label: '单节点共享 (RWO)',
                      description: '适配单节点 K3s，允许多个同节点 Worker Pod 共享挂载',
                    },
                    {
                      value: 'rwx',
                      label: '多节点共享 (RWX)',
                      description: '适配 NFS / CephFS / Longhorn 等跨节点共享存储',
                    },
                  ]}
                  onChange={value => {
                    setDraft(cur => ({ ...cur, workspaceStorageAccessMode: value as ClusterWorkspaceStorageAccessMode }))
                    setError(null)
                  }}
                />
              </FormField>
              <FormField
                label="复用已有 PVC 名称（可选）"
                htmlFor={`${formId}-existing-pvc`}
                hint="留空则自动创建共享 PVC；若填写集群内已存在的 PVC，将直接挂载且删除集群时绝不删除该卷。"
              >
                <input
                  id={`${formId}-existing-pvc`}
                  className="mono"
                  maxLength={253}
                  placeholder="留空则自动创建"
                  value={draft.existingPvcName}
                  onChange={event => {
                    setDraft(cur => ({ ...cur, existingPvcName: event.target.value }))
                    setError(null)
                  }}
                />
              </FormField>
            </div>
            <div className="profile-fields">
              <FormField label="StorageClass（可选）" htmlFor={`${formId}-sc`} hint="留空则使用集群默认 StorageClass；复用已有 PVC 时可不填。">
                <input
                  id={`${formId}-sc`}
                  className="mono"
                  maxLength={120}
                  placeholder="例如：local-path"
                  value={draft.storageClassName}
                  onChange={event => setDraft(cur => ({ ...cur, storageClassName: event.target.value }))}
                />
              </FormField>
              <FormField label="容量 GiB" required={!draft.existingPvcName.trim()} htmlFor={`${formId}-size`}>
                <input
                  id={`${formId}-size`}
                  type="number"
                  min={1}
                  max={1024}
                  value={draft.storageSizeGiB}
                  onChange={event => {
                    setDraft(cur => ({ ...cur, storageSizeGiB: event.target.value }))
                    setError(null)
                  }}
                />
              </FormField>
            </div>
          </>
        ) : null}

        {hasAnyPool ? (
          <FormField
            label="集群默认账号池（按厂商可选）"
            hint="每个动态拉起的 Worker Pod 启动或遇到 429 配额耗尽时，将按独立租约从对应账号池自动领号。"
          >
            <div className="cluster-pool-grid">
              {poolProviderRows.map(({ provider, label, pools }) => {
                const currentVal = draft.accountPoolIds[provider] ?? ''
                if (pools.length === 0 && !currentVal) return null
                const options: ChoiceOption<string>[] = [
                  { value: NONE_OPTION, label: '不绑定默认账号池' },
                  ...pools.map(pool => ({
                    value: pool.id,
                    label: pool.name,
                    description: `${accountPoolStrategyLabels[pool.strategy]} · ${pool.members.length} 个账号`,
                    icon: <HarnessIcon harness={{ id: pool.provider }} size={14} />,
                  })),
                ]
                if (currentVal && !pools.some(pool => pool.id === currentVal)) {
                  options.push({
                    value: currentVal,
                    label: currentVal,
                    description: '已绑定账号池',
                    icon: <HarnessIcon harness={{ id: provider }} size={14} />,
                  })
                }
                return (
                  <FormField
                    key={provider}
                    label={
                      <span className="project-pool-provider-label">
                        <HarnessIcon harness={{ id: provider }} size={14} />
                        <span>{label}</span>
                      </span>
                    }
                  >
                    <SelectControl
                      label={`${label} 集群账号池`}
                      value={currentVal || NONE_OPTION}
                      options={options}
                      disabled={busy}
                      onChange={next => {
                        setDraft(cur => {
                          const updated = { ...cur.accountPoolIds }
                          if (next === NONE_OPTION) delete updated[provider]
                          else updated[provider] = next
                          return { ...cur, accountPoolIds: updated }
                        })
                      }}
                    />
                  </FormField>
                )
              })}
            </div>
          </FormField>
        ) : null}

        <FormField label="描述（可选）" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            maxLength={512}
            placeholder="说明集群算力规模、区域或用途"
            value={draft.description}
            onChange={event => setDraft(cur => ({ ...cur, description: event.target.value }))}
          />
        </FormField>
      </fieldset>

      <div className="dialog-actions">
        <Button variant="quiet" disabled={busy} onClick={onCancel}>取消</Button>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || loadingDeps || (mode === 'create' && kubeDevices.length === 0)}
        >
          {busy ? <LoaderCircle size={14} className="account-spin" aria-hidden="true" /> : null}
          {mode === 'create' ? '创建弹性集群' : '保存集群配置'}
        </Button>
      </div>
    </form>
  )
}

export function ClusterMachineModal(props: {
  api: PlatformApi
  mode: 'create' | 'edit'
  machine?: Machine
  onSaved: (machine: Machine) => void
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  return (
    <EnsureToastProvider>
      <ClusterMachineModalInner {...props} />
    </EnsureToastProvider>
  )
}

function ClusterMachineModalInner({
  api,
  mode,
  machine,
  onSaved,
  onClose,
  onDirtyChange,
}: {
  api: PlatformApi
  mode: 'create' | 'edit'
  machine?: Machine
  onSaved: (machine: Machine) => void
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)

  useEffect(() => { onDirtyChange?.(dirty || busy) }, [dirty, busy, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  function requestClose() {
    if (busy) return
    if (dirty) {
      setDiscardOpen(true)
      return
    }
    onClose()
  }

  return (
    <>
      <Modal
        title={mode === 'create' ? '创建 K8s 弹性集群' : `编辑集群配置 · ${machine?.name ?? ''}`}
        wide
        close={requestClose}
        preventClose={busy}
      >
        <ClusterMachineForm
          api={api}
          mode={mode}
          machine={machine}
          onSaved={onSaved}
          onCancel={requestClose}
          onDirtyChange={setDirty}
          onBusyChange={setBusy}
        />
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
