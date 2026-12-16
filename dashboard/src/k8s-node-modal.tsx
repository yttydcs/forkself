import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { PlatformApi } from './api'
import { DeviceIcon } from './device-icon'
import { DEFAULT_K8S_NAMESPACE, DEFAULT_WORKER_IMAGE } from './device-resource-contract'
import type { DeviceProfile } from './device-resource-contract'
import { FormField } from './form-controls'
import { K8sEnvEditor, envMapToRows, normalizeEnvRows, validateAndBuildEnvMap } from './k8s-env-editor'
import type { K8sEnvRow } from './k8s-env-editor'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type { ClusterImagePullPolicy, K8sNodeConfig, Machine } from './types'
import { Button, DiscardConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

export type K8sNodeDraft = {
  name: string
  description: string
  deviceResourceId: string
  namespace: string
  image: string
  imagePullPolicy: ClusterImagePullPolicy
  controllerUrl: string
  capacity: string
  storageClassName: string
  storageSizeGiB: string
  envRows: K8sEnvRow[]
}

function createInitialK8sNodeDraft(apiOrigin: string, machine?: Machine): K8sNodeDraft {
  const cfg = machine?.k8sNodeConfig
  return {
    name: machine?.name ?? '',
    description: machine?.description ?? '',
    deviceResourceId: cfg?.deviceResourceId ?? '',
    namespace: cfg?.namespace ?? DEFAULT_K8S_NAMESPACE,
    image: cfg?.image ?? DEFAULT_WORKER_IMAGE,
    imagePullPolicy: cfg?.imagePullPolicy ?? 'IfNotPresent',
    controllerUrl: cfg?.controllerUrl ?? (apiOrigin || window.location.origin),
    capacity: String(cfg?.capacity ?? 6),
    storageClassName: cfg?.storageClassName ?? '',
    storageSizeGiB: String(cfg?.storageSizeGiB ?? 20),
    envRows: envMapToRows(cfg?.env),
  }
}

export function isK8sNodeDraftDirty(current: K8sNodeDraft, initial: K8sNodeDraft): boolean {
  return (
    current.name !== initial.name ||
    current.description !== initial.description ||
    current.deviceResourceId !== initial.deviceResourceId ||
    current.namespace !== initial.namespace ||
    current.image !== initial.image ||
    current.imagePullPolicy !== initial.imagePullPolicy ||
    current.controllerUrl !== initial.controllerUrl ||
    current.capacity !== initial.capacity ||
    current.storageClassName !== initial.storageClassName ||
    current.storageSizeGiB !== initial.storageSizeGiB ||
    normalizeEnvRows(current.envRows) !== normalizeEnvRows(initial.envRows)
  )
}

export function K8sNodeForm({
  api,
  mode,
  machine,
  onSaved,
  onCancel,
  onDirtyChange,
  onBusyChange,
}: {
  api: PlatformApi
  mode: 'create' | 'edit'
  machine?: Machine
  onSaved: (machine: Machine) => void
  onCancel: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const toast = useToast()
  const formId = useId()
  const [initialDraft, setInitialDraft] = useState<K8sNodeDraft>(() => createInitialK8sNodeDraft(api.origin, machine))
  const [draft, setDraft] = useState<K8sNodeDraft>(() => createInitialK8sNodeDraft(api.origin, machine))
  const [kubeDevices, setKubeDevices] = useState<DeviceProfile[]>([])
  const [loadingDeps, setLoadingDeps] = useState(true)
  const [depsError, setDepsError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitControllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const dirty = isK8sNodeDraftDirty(draft, initialDraft)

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
          const patchImage = (prev: K8sNodeDraft): K8sNodeDraft =>
            prev.image === DEFAULT_WORKER_IMAGE ? { ...prev, image: defaultWorkerImage } : prev
          setInitialDraft(patchImage)
          setDraft(patchImage)
        })
        .catch(() => {})
    }
    void api.deviceResources(controller.signal)
      .then(res => res.entries.filter(item => item.type === 'kubernetes'))
      .then(devices => {
        if (controller.signal.aborted || !mountedRef.current || api.identityKey !== expectedIdentity) return
        setKubeDevices(devices)
        if (mode === 'create' && devices.length > 0) {
          const first = devices[0]
          const patchDevice = (prev: K8sNodeDraft): K8sNodeDraft =>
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

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = draft.name.trim()
    if (!trimmedName) {
      setError('请输入常用节点名称。')
      return
    }
    if (!draft.deviceResourceId.trim()) {
      setError('请选择关联的 Kubernetes 集群设备。')
      return
    }
    const trimmedNs = draft.namespace.trim()
    if (!trimmedNs) {
      setError('请输入目标 Namespace。')
      return
    }
    const trimmedImage = draft.image.trim()
    if (!trimmedImage) {
      setError('请输入节点容器镜像地址。')
      return
    }
    const trimmedControllerUrl = draft.controllerUrl.trim()
    try {
      const parsedUrl = new URL(trimmedControllerUrl)
      if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
        setError('Controller 回连地址须使用不带账号密码的 http:// 或 https:// 根地址。')
        return
      }
    } catch {
      setError('请输入有效的 Controller 回连地址（如 http://10.3.3.2:24000）。')
      return
    }
    const capacity = Number.parseInt(draft.capacity.trim(), 10)
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 64) {
      setError('并发会话上限须为 1 至 64 之间的整数。')
      return
    }
    const storageSizeGiB = Number.parseInt(draft.storageSizeGiB.trim(), 10)
    if (!Number.isSafeInteger(storageSizeGiB) || storageSizeGiB < 1 || storageSizeGiB > 1024) {
      setError('持久卷容量须为 1 至 1024 GiB 之间的整数。')
      return
    }
    const { env, error: envError } = validateAndBuildEnvMap(draft.envRows)
    if (envError) {
      setError(envError)
      return
    }

    const k8sNodeConfig: K8sNodeConfig = {
      deviceResourceId: draft.deviceResourceId.trim(),
      namespace: trimmedNs,
      image: trimmedImage,
      imagePullPolicy: draft.imagePullPolicy,
      controllerUrl: trimmedControllerUrl,
      capacity,
      storageSizeGiB,
      ...(draft.storageClassName.trim() ? { storageClassName: draft.storageClassName.trim() } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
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
        ? await api.createK8sNodeMachine(
            {
              name: trimmedName,
              ...(trimmedDesc ? { description: trimmedDesc } : {}),
              k8sNodeConfig,
            },
            controller.signal,
          )
        : await api.updateK8sNodeMachine(
            machine!.id,
            {
              name: trimmedName,
              description: trimmedDesc,
              k8sNodeConfig: {
                ...k8sNodeConfig,
                env,
              },
            },
            controller.signal,
          )
      if (!isStale()) {
        // Trigger immediate K8s Deployment reconciliation so user sees the Pod boot right away
        void api.reconcileClusterMachine(res.machine.id).catch(() => {})
        toast.success(mode === 'create' ? `已创建 K8s 常用节点「${res.machine.name}」，正在拉起常驻工作站容器…` : `已更新 K8s 常用节点「${res.machine.name}」。`)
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
          当前尚未登记 Kubernetes 设备资源。请先在「设备 -&gt; 添加设备 -&gt; 登记连接设备」中添加 Kubernetes 集群及其 Kubeconfig 凭据。
        </Notice>
      ) : null}

      {mode === 'create' ? (
        <p className="form-description">
          在 Kubernetes 集群中创建单副本常驻工作站（Deployment + 专属 PVC），持久化保存机器注册身份、检出仓库与构建缓存。创建后与普通电脑完全一致，支持多会话秒开、绑定账号池与同步配置。
        </p>
      ) : null}

      <fieldset className="profile-form" disabled={busy}>
        <div className="profile-fields">
          <FormField label="常用节点名称" required htmlFor={`${formId}-name`}>
            <input
              id={`${formId}-name`}
              autoFocus
              maxLength={120}
              placeholder="例如：NAS · 主力开发节点"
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
            hint={mode === 'edit' ? '创建后不可更换底层 Kubernetes 集群。' : '从个人「设备资源」中选择已登记的 Kubernetes 集群。'}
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
          <FormField label="目标 Namespace" required htmlFor={`${formId}-ns`}>
            <input
              id={`${formId}-ns`}
              className="mono"
              maxLength={120}
              disabled={mode === 'edit'}
              placeholder={DEFAULT_K8S_NAMESPACE}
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
            htmlFor={`${formId}-controller`}
            hint="集群内容器访问 Controller 的 HTTP(S) 根地址（本地开发填内网 IP，生产填公网域名）。"
          >
            <input
              id={`${formId}-controller`}
              className="mono"
              placeholder="http://10.3.3.2:24000"
              value={draft.controllerUrl}
              onChange={event => {
                setDraft(cur => ({ ...cur, controllerUrl: event.target.value }))
                setError(null)
              }}
            />
          </FormField>
        </div>

        <div className="profile-fields">
          <FormField label="节点容器镜像" required htmlFor={`${formId}-image`}>
            <input
              id={`${formId}-image`}
              className="mono"
              maxLength={256}
              placeholder={DEFAULT_WORKER_IMAGE}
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
                { value: 'IfNotPresent', label: 'IfNotPresent（推荐）', description: '优先复用节点本地镜像' },
                { value: 'Always', label: 'Always', description: '重启或更新时始终拉取最新镜像' },
                { value: 'Never', label: 'Never', description: '仅使用集群节点本地已有镜像' },
              ]}
              onChange={value => setDraft(cur => ({ ...cur, imagePullPolicy: value as ClusterImagePullPolicy }))}
            />
          </FormField>
        </div>

        <div className="cluster-scale-grid">
          <FormField
            label="单节点并发会话上限"
            required
            htmlFor={`${formId}-cap`}
            hint="同一常驻容器允许同时运行的对话数量（1..64）。"
          >
            <input
              id={`${formId}-cap`}
              type="number"
              min={1}
              max={64}
              value={draft.capacity}
              onChange={event => {
                setDraft(cur => ({ ...cur, capacity: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField
            label="专属 PVC 持久盘 (GiB)"
            required
            htmlFor={`${formId}-size`}
            hint={mode === 'edit' ? '已创建的持久卷容量不可缩小或变更。' : '同时持久化 /workspace 与节点身份目录。'}
          >
            <input
              id={`${formId}-size`}
              type="number"
              min={1}
              max={1024}
              disabled={mode === 'edit'}
              value={draft.storageSizeGiB}
              onChange={event => {
                setDraft(cur => ({ ...cur, storageSizeGiB: event.target.value }))
                setError(null)
              }}
            />
          </FormField>

          <FormField
            label="StorageClass（可选）"
            htmlFor={`${formId}-sc`}
            hint="留空则使用集群默认 StorageClass（如 local-path）。"
          >
            <input
              id={`${formId}-sc`}
              className="mono"
              maxLength={120}
              disabled={mode === 'edit'}
              placeholder="默认"
              value={draft.storageClassName}
              onChange={event => setDraft(cur => ({ ...cur, storageClassName: event.target.value }))}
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

        <FormField label="描述（可选）" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            maxLength={512}
            placeholder="说明这台常驻工作站的用途或挂载环境"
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
          {mode === 'create' ? '创建 K8s 常用节点' : '保存节点配置'}
        </Button>
      </div>
    </form>
  )
}

export function K8sNodeModal(props: {
  api: PlatformApi
  mode: 'create' | 'edit'
  machine?: Machine
  onSaved: (machine: Machine) => void
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  return (
    <EnsureToastProvider>
      <K8sNodeModalInner {...props} />
    </EnsureToastProvider>
  )
}

function K8sNodeModalInner({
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
        title={mode === 'create' ? '创建 K8s 常用节点' : `编辑 K8s 常用节点 · ${machine?.name ?? ''}`}
        wide
        close={requestClose}
        preventClose={busy}
      >
        <K8sNodeForm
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
