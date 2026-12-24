import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ArrowUpCircle, ArrowUpRight, FolderKanban, HardDrive, Pencil, Plus, RefreshCw, RotateCcw, Server, Settings2, SlidersHorizontal, Trash2, UserRound } from 'lucide-react'
import type { PlatformApi } from './api'
import type { AccountPool } from './account-sync-contract'
import {
  isMachineOtaUpgradable,
  isMachineUpdating,
  otaTargetWarning,
  resolveImageVersionBadge,
  resolveNodeVersionBadge,
  shortNodeCommit,
  supportsBinaryOta,
  updateStatusLabel,
} from './node-update-helpers'
import { NodeVersionLabel } from './node-version-label'
import type { InspectInput, InspectResult, Machine, Operation, Project, ProjectDetail, Session } from './types'
import type { MachineSection, Resource } from './workspace-state'
import { resolveMachineSection } from './workspace-state'
import { ClusterMachineModal } from './cluster-machine-modal'
import { ClusterMachinePanel } from './cluster-machine-panel'
import { MachineCaseLabelsSection } from './domains/automation/MachineCaseLabelsSection'
import { K8sNodeModal } from './k8s-node-modal'
import { MachineIcon } from './machine-icon'
import { MachineResourcesDetails } from './machine-resources'
import { DirectoriesView, HarnessesView } from './management-views'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { Button, Modal, Notice, Status, Tooltip, time } from './ui'
import { isDirectoryWithinRoots, roleLabels } from './composer-helpers'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { errorMessage } from './use-platform'
import { formatBytes, resolveQuotaSummary } from './storage-helpers'
import './private-profiles.css'
import './storage-workbench.css'

export type MachineResource = Extract<Resource, { kind: 'machine' }>
export type DeviceResource = Extract<Resource, { kind: 'machines' } | { kind: 'machine' }>
type NewContext = Omit<Extract<Resource, { kind: 'new' }>, 'kind'>
const sections: { id: MachineSection; label: string }[] = [{ id: 'details', label: '详情' }, { id: 'harnesses', label: 'Harness' }, { id: 'directories', label: '工作目录' }, { id: 'sessions', label: '会话' }]

type MachineViewProps = {
  api?: PlatformApi; hasLegacyCredential?: boolean
  machine?: Machine; resource: MachineResource; projects: Project[]; projectDetails: Record<string, ProjectDetail>; sessions: Session[]; currentUserId?: string
  nodeTargetVersion?: string; canManageNodeUpdate?: boolean
  accountPools?: readonly AccountPool[]
  actions?: ReactNode; leadingAction?: ReactNode; showTitle?: boolean; active?: boolean; projectError?: string | null
  onLoadProject: (id: string, force?: boolean) => void
  onInspect: (machineId: string, harnessId: string, input: InspectInput, signal?: AbortSignal, onCreated?: (operation: Operation) => void) => Promise<InspectResult>
  onCancelInspect?: (id: string) => Promise<boolean>
  onStartChat: (context: NewContext) => void; onOpenProject: (id: string) => void; onOpenSession: (session: Session) => void
  onNavigate: (resource: MachineResource) => void; onBack: () => void; onSettings: () => void; onEditDescription?: (machine: Machine) => void; onEditCapacity?: (machine: Machine) => void
  onClusterUpdated?: (machine: Machine) => void
  onMachineUpdated?: (machine: Machine) => void
  onUpdateMachine?: (machine: Machine) => Promise<void> | void
}

export function MachineView(props: MachineViewProps) {
  return (
    <EnsureToastProvider>
      <MachineViewContent {...props} />
    </EnsureToastProvider>
  )
}

function MachineViewContent({ api, hasLegacyCredential = false, machine, resource, projects, projectDetails, sessions, currentUserId, nodeTargetVersion, canManageNodeUpdate = false, accountPools, actions, leadingAction, showTitle = true, active = true,
  projectError, onLoadProject, onInspect, onCancelInspect, onStartChat, onOpenProject, onOpenSession, onNavigate, onBack, onSettings, onEditDescription, onEditCapacity, onClusterUpdated, onMachineUpdated, onUpdateMachine,
}: MachineViewProps) {
  const toast = useToast()
  const section = resolveMachineSection(resource.section)
  const [visitedHarnessMachine, setVisitedHarnessMachine] = useState<string | null>(null)
  const [clusterEditOpen, setClusterEditOpen] = useState(false)
  const [k8sNodeEditOpen, setK8sNodeEditOpen] = useState(false)
  const [k8sNodeDeleteOpen, setK8sNodeDeleteOpen] = useState(false)
  const [deleteK8sStorage, setDeleteK8sStorage] = useState(false)
  const [reconciling, setReconciling] = useState(false)
  const [nodeActionBusy, setNodeActionBusy] = useState(false)
  const [otaUpdating, setOtaUpdating] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    setClusterEditOpen(false)
    setK8sNodeEditOpen(false)
    setK8sNodeDeleteOpen(false)
    setDeleteK8sStorage(false)
  }, [resource.machineId])
  useEffect(() => { if (section === 'harnesses') setVisitedHarnessMachine(resource.machineId) }, [section, resource.machineId])
  const harnessVisited = section === 'harnesses' || visitedHarnessMachine === resource.machineId
  const tabId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const projectId = resource.projectId ?? ''
  const project = projects.find(item => item.id === projectId)
  const detail = projectDetails[projectId]
  const isLegacy = Boolean(api?.hasLegacyCredential || hasLegacyCredential)
  const isOwner = !isLegacy && Boolean(currentUserId && machine?.ownerId === currentUserId)
  const online = Boolean(machine?.online && !machine.revoked)
  const locations = detail?.locations.filter(location => location.machineId === resource.machineId) ?? []
  const cwd = projectId ? (resource.cwd ?? locations[0]?.cwd) : (resource.cwd ?? machine?.roots[0])
  const scopeReady = projectId ? Boolean(project && detail && cwd && locations.some(location => location.cwd === cwd))
    : Boolean(isOwner && cwd && machine && isDirectoryWithinRoots(cwd, machine.roots, machine.os))
  const inventoryOnly = isOwner && !projectId && !cwd
  const canCreate = Boolean(scopeReady && online && machine?.harnesses.some(harness => harness.available && (!resource.harnessId || harness.id === resource.harnessId)) && (!projectId || project?.myRole === 'owner' || project?.myRole === 'editor'))
  const scopedMachines = useMemo(() => machine ? [machine] : [], [machine])
  const scopedProjects = useMemo(() => project ? [project] : [], [project])
  const boundProjects = useMemo(
    () => projects.filter(item => projectDetails[item.id]?.locations.some(location => location.machineId === resource.machineId)),
    [projects, projectDetails, resource.machineId],
  )
  const projectsLoading = useMemo(
    () => projects.some(item => !projectDetails[item.id]),
    [projects, projectDetails],
  )
  const scopeOptions: ChoiceOption<string>[] = useMemo(() => {
    const items = project && !boundProjects.some(item => item.id === project.id)
      ? [project, ...boundProjects]
      : boundProjects
    return [
      ...(isOwner ? [{ value: '__personal__', label: '个人范围', icon: <UserRound size={13} /> }] : []),
      ...items.map(item => ({ value: item.id, label: item.name, description: roleLabels[item.myRole], icon: <FolderKanban size={13} /> })),
    ]
  }, [isOwner, boundProjects, project])
  const visibleSessions = sessions.filter(session => session.machineId === resource.machineId && (projectId ? session.projectId === projectId : !session.projectId))

  useEffect(() => {
    if (projectId) onLoadProject(projectId)
  }, [projectId, onLoadProject])

  useEffect(() => {
    if (!active || section === 'details' || isLegacy) return
    for (const item of projects) {
      if (!projectDetails[item.id]) onLoadProject(item.id)
    }
  }, [active, section, isLegacy, projects, projectDetails, onLoadProject])

  if (!machine) return <div className="pane-unavailable"><div className="machine-unavailable-nav">{leadingAction}<Button variant="quiet" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" />机器概览</Button></div><Notice>这台机器不存在或你已失去访问权限。</Notice></div>

  function start(context: NewContext) {
    if (!canCreate) return
    const nextHarnessId = context.harnessId ?? resource.harnessId
    const keepModel = resource.modelId && (!context.harnessId || context.harnessId === resource.harnessId)
    onStartChat({ ...(nextHarnessId ? { harnessId: nextHarnessId } : {}), ...(keepModel ? { modelId: resource.modelId } : {}), ...context, machineId: resource.machineId, cwd: context.cwd ?? cwd, projectId: projectId || undefined })
  }

  let scopeNotice: ReactNode = null
  if (!projectId && !isOwner) {
    scopeNotice = projectsLoading
      ? <p className="muted-note" role="status">正在加载可用项目…</p>
      : boundProjects.length
        ? <Notice>请在上方「资源范围」中选择项目，查看这台共享机器的资源。</Notice>
        : <Notice>这台共享机器暂未绑定你可访问的项目目录。</Notice>
  }
  else if (projectId && !project) scopeNotice = <Notice>项目不存在或你已失去访问权限。</Notice>
  else if (projectId && !detail) scopeNotice = projectError ? <Notice tone="error">{projectError}<Button variant="quiet" size="sm" onClick={() => onLoadProject(projectId, true)}>重试加载项目</Button></Notice> : <p className="muted-note" role="status">正在读取项目目录…</p>
  else if (!scopeReady && !inventoryOnly) scopeNotice = <Notice>{projectId ? '当前项目未授权这台机器上的所选目录。' : '所选目录已不在这台机器的允许范围内。'}<Button variant="quiet" size="sm" onClick={() => onNavigate({ ...resource, cwd: undefined, section: 'directories' })}>重新选择目录</Button></Notice>

  const context = <div className="machine-context">{scopeOptions.length ? <SelectControl compact label="资源范围" value={projectId || (isOwner ? '__personal__' : '')} placeholder="选择项目" options={scopeOptions} onChange={next => onNavigate({ ...resource, projectId: next === '__personal__' ? undefined : next, cwd: undefined })} /> : null}
    {inventoryOnly ? <p className="muted-note">请先在 Node 配置中设置允许的工作目录。</p> : null}
  </div>

  const isCluster = machine.kind === 'kubernetes_cluster'
  const isK8sNode = !isCluster && Boolean(machine.k8sNodeConfig)
  const clusterReady = machine.clusterStatus?.readyReplicas ?? 0
  const versionBadge = resolveNodeVersionBadge(machine, nodeTargetVersion)
  const targetWarning = otaTargetWarning(nodeTargetVersion)
  const shortCommit = shortNodeCommit(machine.nodeCommit)
  const binaryOtaCapable = !isCluster && !isK8sNode && supportsBinaryOta(machine) && !machine.revoked
  const serverUpdating = isMachineUpdating(machine)
  const updatingNode = serverUpdating || otaUpdating
  const updateStateText = updateStatusLabel(machine.updateStatus)
  const canTriggerNodeUpdate = Boolean(
    canManageNodeUpdate &&
    onUpdateMachine &&
    binaryOtaCapable &&
    online &&
    !updatingNode &&
    nodeTargetVersion &&
    (isMachineOtaUpgradable(machine, nodeTargetVersion) || machine.updateStatus === 'failed'),
  )
  const updateDisabledReason = !online
    ? '节点当前离线，无法下发更新'
    : !nodeTargetVersion
      ? '尚未在系统设置中配置目标版本'
      : machine.version.trim() === nodeTargetVersion.trim() && machine.updateStatus !== 'failed'
        ? '当前节点已是目标版本'
        : undefined
  const statusLabel = machine.revoked
    ? '已撤销'
    : isCluster
      ? (!online ? '通道离线' : clusterReady > 0 ? '弹性运行中' : '弹性待命')
      : isK8sNode && !online && machine.k8sNodeStatus?.phase === 'provisioning'
        ? '容器拉起中'
        : online
          ? '在线'
          : '离线'
  const statusClass = machine.revoked ? 'status-error' : online ? 'status-idle' : 'status-disconnected'

  async function handleOtaUpdate() {
    if (!onUpdateMachine || !machine || !canTriggerNodeUpdate) return
    setOtaUpdating(true)
    try {
      await onUpdateMachine(machine)
    } finally {
      if (mountedRef.current) setOtaUpdating(false)
    }
  }

  async function handleReconcile() {
    if (!api || !machine || reconciling) return
    setReconciling(true)
    try {
      const res = await api.reconcileClusterMachine(machine.id)
      if (!mountedRef.current) return
      toast.success(isCluster ? '已触发弹性计划扩缩容协调。' : '已同步 K8s 常用节点工作负载。')
      onClusterUpdated?.(res.machine)
    } catch (caught) {
      if (mountedRef.current) toast.error(errorMessage(caught))
    } finally {
      if (mountedRef.current) setReconciling(false)
    }
  }

  async function handleRestartK8sNode() {
    if (!api || !machine || nodeActionBusy || reconciling) return
    setNodeActionBusy(true)
    try {
      await api.updateK8sNodeMachine(machine.id, { restart: true })
      const res = await api.reconcileClusterMachine(machine.id)
      if (!mountedRef.current) return
      toast.success('已触发 K8s 常用节点容器滚动重建（持久盘与节点身份保持不变）。')
      onClusterUpdated?.(res.machine)
    } catch (caught) {
      if (mountedRef.current) toast.error(errorMessage(caught))
    } finally {
      if (mountedRef.current) setNodeActionBusy(false)
    }
  }

  async function handleDeleteK8sNode() {
    if (!api || !machine || nodeActionBusy) return
    setNodeActionBusy(true)
    try {
      await api.deleteK8sNodeMachine(machine.id, deleteK8sStorage)
      const res = await api.reconcileClusterMachine(machine.id).catch(() => null)
      if (!mountedRef.current) return
      setK8sNodeDeleteOpen(false)
      toast.success(deleteK8sStorage ? '已移除 K8s 常用节点及专属 PVC 持久盘。' : '已移除 K8s 常用节点容器（PVC 持久盘已保留）。')
      if (res?.machine) onClusterUpdated?.(res.machine)
      onBack()
    } catch (caught) {
      if (mountedRef.current) toast.error(errorMessage(caught))
    } finally {
      if (mountedRef.current) setNodeActionBusy(false)
    }
  }

  return <div className="machine-page">
    <header className="machine-page-header">
      <div className="machine-page-heading">{leadingAction}
        <Tooltip content="返回机器概览">
          <Button variant="quiet" className="icon-button machine-back-button" aria-label="返回机器概览" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /></Button>
        </Tooltip>
        <span className={`machine-node-icon ${online ? 'online' : ''}`} role="img" aria-label={`机器${statusLabel}`}><MachineIcon os={machine.os} kind={machine.kind} size={20} /><i aria-hidden="true" /></span>
        <div className="machine-page-identity"><h2 className={showTitle ? undefined : 'sr-only'}>{machine.name}</h2></div>
        <span className={`status ${statusClass}`}><i aria-hidden="true" />{statusLabel}</span>
      </div>
      <div className="machine-page-actions">
        <Button size="sm" variant="primary" disabled={!canCreate} onClick={() => start({ harnessId: resource.harnessId })}><Plus size={14} aria-hidden="true" />新建对话</Button>
        {isCluster && isOwner && api ? (
          <>
            <Button variant="quiet" size="sm" disabled={reconciling || machine.revoked} onClick={() => void handleReconcile()}>
              <RefreshCw size={14} className={reconciling ? 'account-spin' : undefined} aria-hidden="true" />同步扩缩容
            </Button>
            <Button variant="quiet" size="sm" disabled={reconciling} onClick={() => setClusterEditOpen(true)}>
              <SlidersHorizontal size={14} aria-hidden="true" />弹性配置
            </Button>
          </>
        ) : null}
        {isK8sNode && isOwner && api && !machine.revoked ? (
          <>
            <Button variant="quiet" size="sm" disabled={reconciling || nodeActionBusy} onClick={() => void handleReconcile()}>
              <RefreshCw size={14} className={reconciling ? 'account-spin' : undefined} aria-hidden="true" />同步状态
            </Button>
            <Button variant="quiet" size="sm" disabled={reconciling || nodeActionBusy} onClick={() => void handleRestartK8sNode()}>
              <RotateCcw size={14} className={nodeActionBusy ? 'account-spin' : undefined} aria-hidden="true" />重启容器
            </Button>
            <Button variant="quiet" size="sm" disabled={reconciling || nodeActionBusy} onClick={() => setK8sNodeEditOpen(true)}>
              <SlidersHorizontal size={14} aria-hidden="true" />节点配置
            </Button>
            <Button variant="quiet" size="sm" disabled={reconciling || nodeActionBusy} onClick={() => { setDeleteK8sStorage(false); setK8sNodeDeleteOpen(true) }}>
              <Trash2 size={14} aria-hidden="true" />移除节点
            </Button>
          </>
        ) : null}
        {binaryOtaCapable && canManageNodeUpdate && onUpdateMachine ? (
          <Tooltip content={updateDisabledReason || targetWarning || `将 ${machine.name} 更新至 ${nodeTargetVersion}`}>
            <Button
              variant={canTriggerNodeUpdate ? 'default' : 'quiet'}
              size="sm"
              disabled={!canTriggerNodeUpdate}
              onClick={() => void handleOtaUpdate()}
            >
              {updatingNode
                ? <RefreshCw size={14} className="account-spin" aria-hidden="true" />
                : <ArrowUpCircle size={14} aria-hidden="true" />}
              {updatingNode ? (updateStateText ?? '更新中…') : targetWarning ? '切换版本' : '更新节点'}
            </Button>
          </Tooltip>
        ) : null}
        {isOwner ? <Button variant="quiet" size="sm" onClick={onSettings}><Settings2 size={14} aria-hidden="true" />机器管理</Button> : null}
        {actions}
      </div>
    </header>
    <div className="machine-view-tabs" role="tablist" aria-label="机器视图">{sections.map((item, index) => <button key={item.id} ref={node => { tabRefs.current[index] = node }} type="button" role="tab" id={`${tabId}-${item.id}`} aria-selected={section === item.id} aria-controls={section === item.id ? `${tabId}-panel` : undefined} tabIndex={section === item.id ? 0 : -1} onClick={() => onNavigate({ ...resource, section: item.id })} onKeyDown={event => {
      const next = event.key === 'ArrowRight' ? (index + 1) % sections.length : event.key === 'ArrowLeft' ? (index + sections.length - 1) % sections.length : event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : -1
      if (next < 0) return
      event.preventDefault(); tabRefs.current[next]?.focus(); onNavigate({ ...resource, section: sections[next].id })
    }}>{item.label}</button>)}</div>
    <section className="machine-page-content" aria-label={`${machine.name} · 机器详情`}>
      <div className="machine-detail-inner" role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${section}`} tabIndex={0}>
        {section === 'details' ? <>
          {isCluster ? (
            <>
              <section className="machine-section" aria-label="描述">
                <div className="machine-section-head">
                  <h3>描述</h3>
                  {isOwner && onEditDescription ? (
                    <Tooltip content="编辑机器描述">
                      <Button variant="quiet" size="sm" aria-label="编辑机器描述" onClick={() => onEditDescription(machine)}>
                        <Pencil size={13} aria-hidden="true" />编辑描述
                      </Button>
                    </Tooltip>
                  ) : null}
                </div>
                <div className="machine-card-panel machine-description-panel">
                  <p className={machine.description ? undefined : 'muted-note'}>{machine.description || (isOwner ? '尚未添加描述' : '未提供')}</p>
                </div>
              </section>
              <ClusterMachinePanel machine={machine} api={api} accountPools={accountPools} />
            </>
          ) : (
            <>
              {isK8sNode && machine.k8sNodeConfig ? (
                <section className="machine-section" aria-label="K8s 常驻工作站托管信息">
                  <div className="machine-section-head">
                    <h3>
                      <Server size={14} aria-hidden="true" />
                      <span>K8s 常用节点托管</span>
                    </h3>
                    <span className="machine-section-meta mono">
                      {machine.k8sNodeConfig.namespace} · {machine.k8sNodeStatus?.workloadName ?? 'Deployment'} · PVC {machine.k8sNodeConfig.storageSizeGiB} GiB
                    </span>
                  </div>
                  <div className="machine-card-panel">
                    <dl className="machine-kv-list">
                      <div className="machine-kv-row">
                        <dt>容器镜像</dt>
                        <dd className="machine-info-version">
                          <span className="mono">{machine.k8sNodeConfig.image}（{machine.k8sNodeConfig.imagePullPolicy}）</span>
                          <NodeVersionLabel badge={resolveImageVersionBadge(machine.k8sNodeConfig.image)} />
                        </dd>
                      </div>
                      {machine.k8sNodeConfig.env && Object.keys(machine.k8sNodeConfig.env).length > 0 ? (
                        <div className="machine-kv-row">
                          <dt>已注入变量</dt>
                          <dd className="mono">{Object.keys(machine.k8sNodeConfig.env).join(', ')}</dd>
                        </div>
                      ) : null}
                    </dl>
                    {machine.k8sNodeStatus?.lastError ? <div className="cluster-card-notice"><Notice tone="error">{machine.k8sNodeStatus.lastError}</Notice></div> : null}
                  </div>
                </section>
              ) : null}
              <section className="machine-section" aria-label="基本信息">
                <div className="machine-section-head">
                  <h3>基本信息</h3>
                  {isOwner && onEditDescription ? (
                    <Tooltip content="编辑机器描述">
                      <Button variant="quiet" size="sm" aria-label="编辑机器描述" onClick={() => onEditDescription(machine)}>
                        <Pencil size={13} aria-hidden="true" />编辑描述
                      </Button>
                    </Tooltip>
                  ) : null}
                </div>
                <div className="machine-card-panel">
                  <dl className="machine-kv-list">
                    <div className="machine-kv-row">
                      <dt>描述</dt>
                      <dd className={machine.description ? 'machine-kv-prewrap' : 'muted-note'}>{machine.description || (isOwner ? '尚未添加描述' : '未提供')}</dd>
                    </div>
                    <div className="machine-kv-row"><dt>系统</dt><dd>{machine.os}</dd></div>
                    <div className="machine-kv-row"><dt>架构</dt><dd>{machine.arch}</dd></div>
                    <div className="machine-kv-row">
                      <dt>Node 版本</dt>
                      <dd className="machine-info-version">
                        {machine.version ? <span className="mono">{machine.version}</span> : null}
                        {shortCommit ? <code className="machine-commit-tag mono">{shortCommit}</code> : null}
                        {machine.nodeChannel ? <span className="machine-channel-tag">{machine.nodeChannel}</span> : null}
                        <NodeVersionLabel badge={versionBadge} />
                      </dd>
                    </div>
                    <div className="machine-kv-row"><dt>最近连接</dt><dd>{time(machine.lastSeen)}</dd></div>
                  </dl>
                </div>
              </section>
              {serverUpdating && updateStateText ? (
                <Notice>
                  <RefreshCw size={14} className="account-spin" aria-hidden="true" />
                  <span>
                    {updateStateText}
                    {machine.updateTargetVersion ? `（目标版本：${machine.updateTargetVersion}）` : ''}
                  </span>
                </Notice>
              ) : null}
              {machine.updateError ? (
                <Notice tone="error">节点更新失败：{machine.updateError}</Notice>
              ) : null}
              <MachineResourcesDetails machine={machine} currentUserId={currentUserId} isLegacy={isLegacy} onEditCapacity={onEditCapacity} />
              {!isLegacy ? (
                <MachineCaseLabelsSection
                  api={api}
                  machine={machine}
                  canEdit={Boolean(canManageNodeUpdate && !machine.revoked)}
                  onUpdated={(updated) => {
                    onMachineUpdated?.(updated)
                    onClusterUpdated?.(updated)
                  }}
                />
              ) : null}
              {machine.storage ? (() => {
                const disk = resolveQuotaSummary({ totalBytes: machine.storage.totalBytes, freeBytes: machine.storage.freeBytes })
                const extraRoots = machine.storage.allowedRoots.filter((root) => root !== machine.storage!.dataRoot)
                return (
                  <section className="machine-section" aria-label="节点存储与沙箱目录">
                    <div className="machine-section-head">
                      <h3>
                        <HardDrive size={14} aria-hidden="true" />
                        <span>节点存储与沙箱目录</span>
                      </h3>
                      {machine.storageRelay ? (
                        <span className={`storage-pill${machine.storageRelay.connected ? ' is-online' : ''}`}>
                          <span className="storage-pill-dot" aria-hidden="true" />
                          {machine.storageRelay.connected ? '存储通道已连接' : '存储通道未连接'}
                        </span>
                      ) : null}
                    </div>
                    <div className="machine-card-panel machine-storage-card">
                      {disk ? (
                        <div className="storage-capacity">
                          <div className="storage-capacity-meta">
                            <span>磁盘已用 <strong>{formatBytes(disk.used)}</strong> / {formatBytes(disk.total)}</span>
                            <span>剩余 {formatBytes(disk.free)}</span>
                          </div>
                          <div className="storage-capacity-track" role="progressbar" aria-valuenow={disk.percent} aria-valuemin={0} aria-valuemax={100}>
                            <div
                              className={`storage-capacity-fill${disk.tone === 'warning' ? ' is-warning' : disk.tone === 'danger' ? ' is-danger' : ''}`}
                              style={{ width: `${disk.percent}%` }}
                            />
                          </div>
                        </div>
                      ) : null}
                      <dl className="machine-storage-paths">
                        <div className="machine-storage-path-row">
                          <dt>数据白名单根目录</dt>
                          <dd><code className="mono">{machine.storage.dataRoot}</code></dd>
                        </div>
                        <div className="machine-storage-path-row">
                          <dt>存储空间目录</dt>
                          <dd><code className="mono">{machine.storage.storageDir}</code></dd>
                        </div>
                        <div className="machine-storage-path-row">
                          <dt>工作区目录</dt>
                          <dd><code className="mono">{machine.storage.workspaceDir}</code></dd>
                        </div>
                        {extraRoots.length > 0 ? (
                          <div className="machine-storage-path-row">
                            <dt>扩展白名单目录</dt>
                            <dd className="storage-chip-row">
                              {extraRoots.map((root) => (
                                <span key={root} className="storage-pill mono">{root}</span>
                              ))}
                            </dd>
                          </div>
                        ) : null}
                      </dl>
                    </div>
                  </section>
                )
              })() : null}
            </>
          )}
        </> : null}
        {section !== 'details' ? context : null}
        {section !== 'details' && scopeNotice ? <div className="machine-scope-notice">{scopeNotice}</div> : null}
        <div hidden={section !== 'harnesses'}>{harnessVisited && !scopeNotice ? <HarnessesView key={`${machine.id}:${projectId}`} active={active && section === 'harnesses'} embedded lockProject hideContextControls machines={scopedMachines} projects={scopedProjects} projectDetails={projectDetails} sessions={sessions} currentUserId={currentUserId} initialMachineId={machine.id} initialProjectId={projectId} initialHarnessId={resource.harnessId} initialCwd={cwd} initialModelId={resource.modelId} onLoadProject={onLoadProject} onInspect={onInspect} onCancelInspect={onCancelInspect} onStartChat={start} onContextChange={context => onNavigate({ ...resource, ...context })} /> : null}</div>
        {section === 'directories' && !scopeNotice ? <DirectoriesView key={`${machine.id}:${projectId}`} embedded machines={scopedMachines} projects={scopedProjects} projectDetails={projectDetails} initialMachineId={machine.id} initialProjectId={projectId} onLoadProject={onLoadProject} onStartChat={start} onOpenProject={onOpenProject} onOpenMachines={onBack} /> : null}
        {section === 'sessions' && !scopeNotice ? (
          visibleSessions.length ? (
            <div className="machine-card-panel machine-session-card">
              <div className="machine-session-list">
                {visibleSessions.map(session => {
                  const matchedHarness = machine.harnesses.find(item => item.id === session.harnessId)
                  return <button type="button" key={session.id} className="machine-session-row" onClick={() => onOpenSession(session)}><HarnessIcon harness={matchedHarness ?? { id: session.harnessId }} /><span>{session.title}<small>{matchedHarness ? harnessLabel(matchedHarness, machine.harnesses) : session.harnessId}</small></span><Status status={session.status} /><ArrowUpRight size={14} aria-hidden="true" /></button>
                })}
              </div>
            </div>
          ) : (
            <div className="machine-card-panel machine-empty-card">
              <p className="muted-note">当前范围下还没有会话。</p>
            </div>
          )
        ) : null}
      </div>
    </section>
    {clusterEditOpen && isCluster && api ? (
      <ClusterMachineModal
        api={api}
        mode="edit"
        machine={machine}
        onSaved={(updated) => {
          setClusterEditOpen(false)
          onClusterUpdated?.(updated)
        }}
        onClose={() => setClusterEditOpen(false)}
      />
    ) : null}
    {k8sNodeEditOpen && isK8sNode && api ? (
      <K8sNodeModal
        api={api}
        mode="edit"
        machine={machine}
        onSaved={(updated) => {
          setK8sNodeEditOpen(false)
          onClusterUpdated?.(updated)
        }}
        onClose={() => setK8sNodeEditOpen(false)}
      />
    ) : null}
    {k8sNodeDeleteOpen && isK8sNode && api ? (
      <Modal
        title={`移除 K8s 常用节点 · ${machine.name}`}
        close={() => { if (!nodeActionBusy) setK8sNodeDeleteOpen(false) }}
        preventClose={nodeActionBusy}
      >
        <div className="dialog-body">
          <p className="form-description">
            将在 Kubernetes 集群（<span className="mono">{machine.k8sNodeConfig?.namespace}</span>）中销毁该节点的常驻 Deployment 与 Secret，并撤销机器访问权限。
          </p>
          <label className="k8s-delete-pvc-check">
            <input
              type="checkbox"
              checked={deleteK8sStorage}
              disabled={nodeActionBusy}
              onChange={event => setDeleteK8sStorage(event.target.checked)}
            />
            <span>同时删除专属 PVC 持久盘（{machine.k8sNodeConfig?.storageSizeGiB} GiB，将清空已检出代码仓库与节点缓存）</span>
          </label>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={nodeActionBusy} onClick={() => setK8sNodeDeleteOpen(false)}>取消</Button>
            <Button variant="danger" disabled={nodeActionBusy} onClick={() => void handleDeleteK8sNode()}>
              {nodeActionBusy ? '正在移除…' : '确认移除'}
            </Button>
          </div>
        </div>
      </Modal>
    ) : null}
  </div>
}
