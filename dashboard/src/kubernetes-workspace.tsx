import { useEffect, useId, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Box, Boxes, FileText, Folder, Layers, RefreshCw, RotateCw, Settings2, SlidersHorizontal, SquareTerminal } from 'lucide-react'
import type { DeviceProfile } from './device-resource-contract'
import { CheckboxControl, FormField } from './form-controls'
import type { KubeContainer, KubePod, KubeWorkload, RemoteQueryInput, WorkloadTarget } from './remote-contract'
import { workloadTarget } from './remote-contract'
import { EnsureToastProvider, useToast } from './toast'
import type { RemoteWorkspace } from './use-remote-workspace'
import { findRemoteWorkload, remoteQueryKey, useRemoteDirty } from './use-remote-workspace'
import { remoteSessionLabel } from './remote-session-label'
import { RemoteSessionActions } from './remote-session-actions'
import { NavTree, NavTreeItem } from './nav-tree'
import type { OpenPlacement, RemoteResource, Resource } from './workspace-state'
import { ActionMenu, Button, Modal, Notice, Tooltip } from './ui'
import type { ActionMenuItem } from './ui'
import { SelectControl } from './select-control'
import { errorMessage } from './use-platform'
import './remote-workspace.css'

export type RemoteOpen = (resource: RemoteResource, placement?: OpenPlacement) => void
export type RemoteDrag = (event: React.DragEvent<HTMLElement>, resource: RemoteResource) => void
export function remoteOpenItems(resource: RemoteResource, open: RemoteOpen): ActionMenuItem[] {
  return [
    { id: 'tab', label: '在新标签打开', onSelect: () => open(resource, 'tab') },
    { id: 'right', label: '在右侧打开', onSelect: () => open(resource, 'right') },
    { id: 'bottom', label: '在下方打开', onSelect: () => open(resource, 'bottom') },
  ]
}

function StateDot({ ready, label }: { ready?: boolean; label: string }) {
  return <span className={`remote-dot ${ready === undefined ? 'unknown' : ready ? 'ready' : 'warning'}`} role="img" aria-label={label} />
}

export type RemoteBranchExpansion = { expanded: boolean; toggle: () => void }

function LazyBranch({
  label,
  icon,
  resource,
  entry,
  onLoad,
  open,
  drag,
  children,
  suffix,
  root = false,
  selected = false,
  forceExpanded = false,
  expansion,
}: {
  label: string
  icon: ReactNode
  resource: RemoteResource
  entry?: ReturnType<RemoteWorkspace['query']> extends Promise<infer T> ? { result?: T; loading: boolean; error?: string; stale?: boolean } : never
  onLoad: () => Promise<unknown>
  open: RemoteOpen
  drag?: RemoteDrag
  children: ReactNode
  suffix?: ReactNode
  root?: boolean
  selected?: boolean
  forceExpanded?: boolean
  expansion?: RemoteBranchExpansion
}) {
  const [expanded, setExpanded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isExpanded = forceExpanded || (expansion?.expanded ?? expanded)

  async function load() {
    setError(null)
    try {
      await onLoad()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  function toggle() {
    const nextExpanded = !isExpanded
    if (expansion) expansion.toggle()
    else setExpanded(nextExpanded)
    if (nextExpanded && !entry?.result && !entry?.loading) void load()
  }

  return (
    <NavTreeItem
      emphasis={root ? 'root' : 'default'}
      label={label}
      icon={icon}
      selected={selected}
      onSelect={() => open(resource)}
      expandable
      expanded={isExpanded}
      expandToggleDisabled={forceExpanded}
      expandLabel={`${isExpanded ? '收起' : '展开'} ${label}`}
      onToggle={toggle}
      draggable={Boolean(drag)}
      onDragStart={event => drag?.(event, resource)}
      actions={suffix}
    >
      {entry?.loading ? <p className="rail-hint" role="status">正在读取…</p> : null}
      {error || entry?.error ? (
        <div className="remote-tree-error" role="alert">
          {error || entry?.error}
          <Button variant="quiet" size="sm" onClick={() => void load()}>重试</Button>
        </div>
      ) : null}
      {entry?.stale ? <p className="rail-hint">上次结果</p> : null}
      {entry?.result ? children : !entry?.loading && !error && !entry?.error ? (
        <Button variant="quiet" size="sm" className="nav-tree-inline-action" onClick={() => void load()}>读取</Button>
      ) : null}
    </NavTreeItem>
  )
}

export function NamespaceBranch({ remote, device, namespace, selected, search = '', open, drag }: {
  remote: RemoteWorkspace
  device: DeviceProfile
  namespace: string
  selected?: Resource
  search?: string
  open: RemoteOpen
  drag?: RemoteDrag
}) {
  const entry = remote.queries[remoteQueryKey(device.id, 'workloads', namespace)]
  const query = search.trim().toLocaleLowerCase()
  const nsMatches = !query || namespace.toLocaleLowerCase().includes(query)
  const allWorkloads = entry?.result?.workloads ?? []
  const matchedWorkloads = query && !nsMatches
    ? allWorkloads.filter(workload =>
        workload.name.toLocaleLowerCase().includes(query) ||
        remote.sessions.some(session => session.deviceId === device.id && session.target?.namespace === namespace && [session.title, remoteSessionLabel(session)].join(' ').toLocaleLowerCase().includes(query)),
      )
    : allWorkloads
  const isSelected = selected?.kind === 'kubernetes' && selected.deviceId === device.id && selected.namespace === namespace && !selected.target
  const forceExpanded = Boolean(query && !nsMatches && matchedWorkloads.length > 0)

  return (
    <LazyBranch
      label={namespace}
      icon={<Folder size={14} aria-hidden="true" />}
      resource={{ kind: 'kubernetes', deviceId: device.id, namespace }}
      entry={entry}
      selected={isSelected}
      forceExpanded={forceExpanded}
      onLoad={() => remote.query(device, 'workloads', namespace, undefined, Boolean(entry?.error))}
      open={open}
      drag={drag}
    >
      {matchedWorkloads.map(workload => (
        <WorkloadRow key={workload.uid} remote={remote} device={device} workload={workload} selected={selected} open={open} drag={drag} tree />
      ))}
      {entry?.result && !matchedWorkloads.length ? <p className="rail-hint">没有工作负载</p> : null}
      {entry?.result?.partial || entry?.result?.nextContinue ? (
        <Button variant="quiet" size="sm" onClick={() => open({ kind: 'kubernetes', deviceId: device.id, namespace }, 'focused')}>
          更多工作负载
        </Button>
      ) : null}
    </LazyBranch>
  )
}

export function ClusterBranch({ remote, device, selected, search = '', open, drag, expansion }: {
  remote: RemoteWorkspace
  device: DeviceProfile
  expansion?: RemoteBranchExpansion
  selected?: Resource
  search?: string
  open: RemoteOpen
  drag?: RemoteDrag
}) {
  const entry = remote.queries[remoteQueryKey(device.id, 'namespaces')]
  const query = search.trim().toLocaleLowerCase()
  const deviceMatches = !query || `${device.name} ${device.endpoint}`.toLocaleLowerCase().includes(query)
  const allNamespaces = entry?.result?.namespaces ?? []
  const matchedNamespaces = query && !deviceMatches
    ? allNamespaces.filter(ns => {
        if (ns.name.toLocaleLowerCase().includes(query)) return true
        const wlEntry = remote.queries[remoteQueryKey(device.id, 'workloads', ns.name)]
        if (wlEntry?.result?.workloads?.some(w => w.name.toLocaleLowerCase().includes(query))) return true
        return remote.sessions.some(session => session.deviceId === device.id && session.target?.namespace === ns.name && [session.title, remoteSessionLabel(session)].join(' ').toLocaleLowerCase().includes(query))
      })
    : allNamespaces
  const isSelected = selected?.kind === 'kubernetes' && selected.deviceId === device.id && !selected.namespace
  const forceExpanded = Boolean(query && !deviceMatches && matchedNamespaces.length > 0)

  return (
    <LazyBranch
      root
      expansion={expansion}
      label={device.name}
      icon={<Boxes size={16} aria-hidden="true" />}
      resource={{ kind: 'kubernetes', deviceId: device.id }}
      entry={entry}
      selected={isSelected}
      forceExpanded={forceExpanded}
      onLoad={() => remote.query(device, 'namespaces', undefined, undefined, Boolean(entry?.error))}
      open={open}
      drag={drag}
      suffix={
        <ActionMenu
          label={`${device.name} 集群操作`}
          showTooltip={false}
          items={[
            { id: 'settings', label: '连接设置', icon: <Settings2 size={13} />, onSelect: () => remote.configure(device) },
            ...remoteOpenItems({ kind: 'kubernetes', deviceId: device.id }, open),
          ]}
        />
      }
    >
      {matchedNamespaces.map(namespace => (
        <NamespaceBranch key={namespace.uid} remote={remote} device={device} namespace={namespace.name} selected={selected} search={search} open={open} drag={drag} />
      ))}
      {entry?.result && !matchedNamespaces.length ? <p className="rail-hint">没有可读取的命名空间</p> : null}
      {entry?.result?.partial || entry?.result?.nextContinue ? <p className="rail-hint">部分结果 · 在右侧查看</p> : null}
    </LazyBranch>
  )
}

export function WorkloadRow({ remote, device, workload, selected, open, drag, tree = false }: {
  remote: RemoteWorkspace
  device: DeviceProfile
  workload: KubeWorkload
  selected?: Resource
  open: RemoteOpen
  drag?: RemoteDrag
  tree?: boolean
}) {
  const canListPods = workload.kind !== 'CronJob'
  const replicasMeaningful = ['Deployment', 'StatefulSet', 'DaemonSet'].includes(workload.kind)
  const target = workloadTarget(workload)
  const resource: RemoteResource = { kind: 'kubernetes', deviceId: device.id, namespace: workload.namespace, ...(canListPods ? { target } : {}) }
  const [expanded, setExpanded] = useState(false)
  const [action, setAction] = useState<'restart' | 'scale' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const entry = remote.queries[remoteQueryKey(device.id, 'pods', workload.namespace, target)]
  const isSelected = selected?.kind === 'kubernetes' && selected.deviceId === device.id && selected.namespace === workload.namespace && selected.target?.uid === workload.uid

  async function load() {
    try {
      setError(null)
      await remote.query(device, 'pods', workload.namespace, target, Boolean(entry?.error))
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  const actions: ActionMenuItem[] = [
    ...remoteOpenItems(resource, open),
    ...(['Deployment', 'StatefulSet', 'DaemonSet'].includes(workload.kind) ? [{ id: 'restart', label: '重启', icon: <RotateCw size={13} />, dividerBefore: true, onSelect: () => setAction('restart') }] : []),
    ...(['Deployment', 'StatefulSet'].includes(workload.kind) ? [{ id: 'scale', label: '副本数', icon: <SlidersHorizontal size={13} />, onSelect: () => setAction('scale') }] : []),
  ]

  return (
    <NavTreeItem
      className={tree ? undefined : 'remote-workload'}
      nodeKey={`workload:${workload.uid}`}
      label={workload.name}
      ariaLabel={workload.name}
      icon={<Layers size={14} aria-hidden="true" />}
      selected={isSelected}
      onSelect={() => open(resource)}
      expandable
      expanded={canListPods ? expanded : false}
      expandDisabled={!canListPods}
      expandLabel={canListPods ? `${expanded ? '收起' : '展开'} ${workload.name}` : `${workload.name} 仅查看`}
      onToggle={() => {
        if (!canListPods) return
        const nextExpanded = !expanded
        setExpanded(nextExpanded)
        if (nextExpanded && !entry?.result && !entry?.loading) void load()
      }}
      draggable={Boolean(drag)}
      onDragStart={event => drag?.(event, resource)}
      meta={
        replicasMeaningful ? (
          <>
            <span className="nav-tree-count">{workload.readyReplicas}/{workload.desiredReplicas}</span>
            <StateDot
              ready={workload.desiredReplicas === 0 ? undefined : workload.readyReplicas >= workload.desiredReplicas}
              label={workload.desiredReplicas === 0 ? '已缩容为 0' : `${workload.readyReplicas}/${workload.desiredReplicas} 就绪`}
            />
          </>
        ) : (
          <span className="nav-tree-count">{workload.kind}</span>
        )
      }
      actions={<ActionMenu label={`${workload.name} 工作负载操作`} showTooltip={false} items={actions} />}
      afterGroup={
        action ? (
          <EnsureToastProvider>
            <WorkloadAction remote={remote} device={device} target={target} initialReplicas={workload.desiredReplicas} action={action} close={() => setAction(null)} />
          </EnsureToastProvider>
        ) : null
      }
    >
      {entry?.loading ? <p className="rail-hint" role="status">正在读取 Pod…</p> : null}
      {error || entry?.error ? (
        <div className="remote-tree-error" role="alert">
          {error || entry?.error}
          <Button size="sm" variant="quiet" onClick={() => void load()}>重试</Button>
        </div>
      ) : null}
      {entry?.result?.pods?.map(pod => <PodRow key={pod.uid} remote={remote} device={device} pod={pod} selected={selected} open={open} />)}
      {entry?.result && !entry.result.pods?.length ? <p className="rail-hint">没有 Pod</p> : null}
      {entry?.result?.partial || entry?.result?.nextContinue ? <p className="rail-hint">部分结果</p> : null}
    </NavTreeItem>
  )
}

function PodRow({ remote, device, pod, selected, open }: { remote: RemoteWorkspace; device: DeviceProfile; pod: KubePod; selected?: Resource; open: RemoteOpen }) {
  const [expanded, setExpanded] = useState(false)
  const podReady = pod.phase === 'Succeeded'
    ? true
    : pod.phase === 'Running'
      ? pod.readyContainers === pod.totalContainers
      : pod.phase === 'Pending'
        ? undefined
        : false

  return (
    <NavTreeItem
      nodeKey={`pod:${pod.uid}`}
      label={pod.name}
      ariaLabel={pod.name}
      icon={<Box size={14} aria-hidden="true" />}
      expandable
      expanded={expanded}
      onToggle={() => setExpanded(value => !value)}
      meta={
        <>
          <span className="nav-tree-count">{pod.readyContainers}/{pod.totalContainers}</span>
          <StateDot ready={podReady} label={`${pod.phase} · ${pod.readyContainers}/${pod.totalContainers} 就绪`} />
        </>
      }
    >
      {pod.containers.map(container => <ContainerRow key={container.name} remote={remote} device={device} pod={pod} container={container} selected={selected} open={open} />)}
    </NavTreeItem>
  )
}

function ContainerRow({ remote, device, pod, container, selected, open }: { remote: RemoteWorkspace; device: DeviceProfile; pod: KubePod; container: KubeContainer; selected?: Resource; open: RemoteOpen }) {
  const [expanded, setExpanded] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const target = { namespace: pod.namespace!, podName: pod.name, podUid: pod.uid, container: container.name }
  const running = container.state.toLowerCase() === 'running'
  const containerSessions = remote.sessions.filter(
    session => session.deviceId === device.id && session.target?.podUid === pod.uid && session.target.container === container.name,
  )
  const hasSubItems = containerSessions.length > 0 || Boolean(error)

  async function start(logs: boolean) {
    if (busy || !pod.namespace || !logs && !running) return
    setBusy(true)
    setError(null)
    try {
      const session = await remote.start(device, logs ? 'kubernetes_logs' : 'kubernetes_exec', target)
      open({ kind: logs ? 'kubernetes-logs' : 'terminal', sessionId: session.id }, 'tab')
      setExpanded(true)
    } catch (caught) {
      setError(errorMessage(caught))
      setExpanded(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <NavTreeItem
      nodeKey={`container:${pod.uid}:${container.name}`}
      label={container.name}
      ariaLabel={container.name}
      icon={<Box size={13} aria-hidden="true" />}
      disabled={busy}
      onSelect={() => void start(true)}
      expandable={hasSubItems}
      expanded={hasSubItems && expanded}
      onToggle={() => setExpanded(value => !value)}
      meta={<StateDot ready={container.ready} label={`${container.state}${container.reason ? ` · ${container.reason}` : ''}`} />}
      actions={
        <ActionMenu
          label={`${container.name} 容器操作`}
          showTooltip={false}
          items={[
            { id: 'logs', label: '日志', icon: <FileText size={13} />, disabled: busy, onSelect: () => void start(true) },
            { id: 'terminal', label: '终端（/bin/sh）', icon: <SquareTerminal size={13} />, disabled: busy || !running, onSelect: () => void start(false) },
          ]}
        />
      }
    >
      {error ? <p className="remote-tree-error" role="alert">{error}</p> : null}
      {containerSessions.map(session => {
        const resource = { kind: session.kind === 'kubernetes_logs' ? 'kubernetes-logs' as const : 'terminal' as const, sessionId: session.id }
        const isSelected = selected?.kind === resource.kind && selected.sessionId === session.id
        return (
          <NavTreeItem
            key={session.id}
            nodeKey={`kube-session:${session.id}`}
            label={remoteSessionLabel(session)}
            ariaLabel={`${remoteSessionLabel(session)} · ${session.title} · ${session.id}`}
            icon={session.kind === 'kubernetes_logs' ? <FileText size={12} aria-hidden="true" /> : <SquareTerminal size={12} aria-hidden="true" />}
            selected={isSelected}
            onSelect={() => open(resource)}
            actions={<RemoteSessionActions remote={remote} session={session} label={`${session.title} 操作`} showTooltip={false} items={remoteOpenItems(resource, open)} />}
          />
        )
      })}
    </NavTreeItem>
  )
}

function WorkloadAction({ remote, device, target: original, initialReplicas, action, close }: {
  remote: RemoteWorkspace
  device: DeviceProfile
  target: WorkloadTarget
  initialReplicas: number
  action: 'restart' | 'scale'
  close: () => void
}) {
  const toast = useToast()
  const replicasId = useId()
  const [target, setTarget] = useState(original)
  const [replicas, setReplicas] = useState(String(initialReplicas))
  const [zero, setZero] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadRequired, setReloadRequired] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  useRemoteDirty(remote, true)

  async function readback() {
    setBusy(true)
    try {
      const current = await findRemoteWorkload(target, cursor => remote.query(device, 'workloads', target.namespace, undefined, true, cursor, false))
      setTarget(workloadTarget(current))
      setReloadRequired(false)
      setNotice('已刷新状态，请核对后再操作。')
      setError(null)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || reloadRequired || (action === 'scale' && !valid)) return
    setBusy(true)
    setError(null)
    try {
      await remote.action(device, {
        action,
        target,
        ...(action === 'scale' ? { replicas: Number(replicas), ...(Number(replicas) === 0 ? { confirmScaleToZero: zero } : {}) } : {}),
      })
      toast.success(action === 'restart' ? `已重启 ${target.name}。` : `已调整 ${target.name} 副本数为 ${Number(replicas)}。`)
      await Promise.all([
        remote.query(device, 'workloads', target.namespace, undefined, true),
        remote.query(device, 'overview', target.namespace, undefined, true),
      ])
      close()
    } catch (caught) {
      setError(errorMessage(caught))
      setReloadRequired(true)
    } finally {
      setBusy(false)
    }
  }

  if (!remote.enabled) return null
  const validInteger = /^\d+$/.test(replicas) && Number(replicas) <= 1000
  const isZero = validInteger && Number(replicas) === 0
  const valid = validInteger && (!isZero || zero)
  const isDangerous = action === 'restart' || (action === 'scale' && isZero)

  return (
    <Modal title={action === 'restart' ? '重启工作负载？' : '调整副本数'} close={() => { if (!busy) close() }} preventClose={busy}>
      <form className="dialog-body" onSubmit={event => void submit(event)}>
        <p className="remote-exact-target">{target.namespace} / {target.kind} / {target.name}</p>
        {action === 'scale' ? (
          <>
            <FormField
              label="副本数"
              htmlFor={replicasId}
              error={!validInteger ? '请输入 0 到 1000 的整数。' : undefined}
            >
              <input
                id={replicasId}
                autoFocus
                type="number"
                min={0}
                max={1000}
                step={1}
                value={replicas}
                disabled={busy}
                onChange={event => {
                  const next = event.target.value
                  setReplicas(next)
                  if (Number(next) !== 0) setZero(false)
                }}
              />
            </FormField>
            {isZero ? (
              <CheckboxControl checked={zero} disabled={busy} onChange={event => setZero(event.target.checked)}>
                确认缩为 0，停止所有副本
              </CheckboxControl>
            ) : null}
          </>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        {notice ? <p className="muted-note" role="status">{notice}</p> : null}
        <div className="dialog-actions">
          {reloadRequired ? <Button variant="quiet" disabled={busy} onClick={() => void readback()}>重新读取状态</Button> : null}
          <Button variant="quiet" disabled={busy} onClick={close}>取消</Button>
          <Button
            type="submit"
            variant={isDangerous ? 'danger' : 'primary'}
            disabled={busy || reloadRequired || (action === 'scale' && !valid)}
          >
            {busy ? '正在处理…' : action === 'restart' ? '确认重启' : '应用副本数'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function KubernetesPane(props: { remote: RemoteWorkspace; resource: Extract<Resource, { kind: 'kubernetes' }>; leadingAction?: ReactNode; actions?: ReactNode; open: RemoteOpen }) {
  return (
    <EnsureToastProvider>
      <KubernetesPaneContent {...props} />
    </EnsureToastProvider>
  )
}

function KubernetesPaneContent({ remote, resource, leadingAction, actions, open }: { remote: RemoteWorkspace; resource: Extract<Resource, { kind: 'kubernetes' }>; leadingAction?: ReactNode; actions?: ReactNode; open: RemoteOpen }) {
  const device = remote.devices.find(item => item.id === resource.deviceId)
  const [kind, setKind] = useState<RemoteQueryInput['kind']>('workloads')
  const [error, setError] = useState<string | null>(null)
  const [pageCursors, setPageCursors] = useState<(string | undefined)[]>([undefined])
  const queryKind = resource.namespace ? resource.target ? 'pods' : kind : 'namespaces'
  const entry = remote.queries[remoteQueryKey(resource.deviceId, queryKind, resource.namespace, resource.target)]
  const overview = remote.queries[remoteQueryKey(resource.deviceId, 'overview', resource.namespace)]

  async function load(force = false, cursor?: string): Promise<boolean> {
    if (!device) return false
    setError(null)
    try {
      await Promise.all([
        remote.query(device, queryKind, resource.namespace, resource.target, force, cursor),
        ...(!resource.target ? [remote.query(device, 'overview', resource.namespace, undefined, force)] : []),
      ])
      return true
    } catch (caught) {
      setError(errorMessage(caught))
      return false
    }
  }

  useEffect(() => {
    setPageCursors([undefined])
  }, [remote.identity, device?.id, device?.version, queryKind, resource.namespace, resource.target?.uid])

  useEffect(() => {
    if (device && !entry?.result && !entry?.loading && remote.enabled) void load()
  }, [remote.identity, remote.enabled, device?.id, device?.version, queryKind, resource.namespace, resource.target?.uid])

  async function goNextPage() {
    const nextToken = entry?.result?.nextContinue
    if (!nextToken || !device) return
    const ok = await load(true, nextToken)
    if (ok) setPageCursors(prev => [...prev, nextToken])
  }

  async function goPrevPage() {
    if (pageCursors.length <= 1 || !device) return
    const nextStack = pageCursors.slice(0, -1)
    const prevToken = nextStack.at(-1)
    const ok = await load(true, prevToken)
    if (ok) setPageCursors(nextStack)
  }

  function refreshCurrent() {
    setPageCursors([undefined])
    void load(true)
  }

  if (!device) {
    return (
      <section className="remote-pane" aria-label="集群资源">
        {leadingAction || actions ? (
          <header className="remote-pane-header">
            <div className="remote-pane-title">
              {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
              <Boxes size={16} aria-hidden="true" />
              <strong>集群资源</strong>
            </div>
            <div className="remote-pane-actions">
              {actions ? <div className="remote-inline-actions">{actions}</div> : null}
            </div>
          </header>
        ) : null}
        <div className="pane-unavailable">
          {remote.loaded ? (
            <Notice tone="error">连接设备不存在或你已失去访问权限。</Notice>
          ) : (
            <p className="muted-note" role="status">正在读取连接设备…</p>
          )}
        </div>
      </section>
    )
  }

  return (
    <>
      {!remote.enabled ? <div className="pane-unavailable"><Notice>请先登录个人账户以管理集群资源。</Notice></div> : null}
      <section hidden={!remote.enabled} className="remote-pane" aria-label="集群资源">
        <header className="remote-pane-header">
          <div className="remote-pane-title">
            {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
            <Boxes size={16} aria-hidden="true" />
            <Tooltip content={device.name}>
              <strong>{device.name}</strong>
            </Tooltip>
            {resource.namespace ? <span className="remote-scope">{resource.namespace}</span> : null}
          </div>
          <div className="remote-pane-actions">
            <Button variant="quiet" className="icon-button" aria-label="刷新集群资源" title="刷新" disabled={entry?.loading} onClick={refreshCurrent}>
              <RefreshCw size={14} aria-hidden="true" />
            </Button>
            <Button variant="quiet" className="icon-button" aria-label="集群连接设置" title="连接设置" onClick={() => remote.configure(device)}>
              <Settings2 size={14} aria-hidden="true" />
            </Button>
            {actions ? <div className="remote-inline-actions">{actions}</div> : null}
          </div>
        </header>
        <div className="remote-kube-content">
          {resource.target ? (
            <p className="remote-exact-target">{resource.target.kind} / {resource.target.name}</p>
          ) : resource.namespace ? (
            <SelectControl
              compact
              label="资源类型"
              value={kind}
              options={[
                { value: 'workloads', label: '工作负载' },
                { value: 'pods', label: 'Pod' },
                { value: 'services', label: '服务' },
              ]}
              onChange={value => setKind(value as RemoteQueryInput['kind'])}
            />
          ) : null}
          {entry?.loading ? <p className="muted-note" role="status">正在读取…</p> : null}
          {error || entry?.error ? (
            <Notice tone="error">
              {error || entry?.error}
              <Button variant="quiet" size="sm" onClick={refreshCurrent}>重试</Button>
              <Button variant="quiet" size="sm" onClick={() => remote.configure(device)}>连接设置</Button>
            </Notice>
          ) : null}
          {entry?.stale ? <p className="muted-note">上次读取的结果</p> : null}
          {entry?.result?.partial ? <p className="muted-note">仅显示部分结果。</p> : null}
          {!resource.target && overview?.result?.partial ? <p className="muted-note">概览未完整读取，暂不显示总数。</p> : null}
          {!resource.target && overview?.result?.counts && !overview.result.partial && !overview.result.nextContinue ? (
            <p className="remote-counts">
              {overview.stale || overview.loading ? '上次结果 · ' : ''}
              工作负载 {overview.result.counts.workloads} · Pod {overview.result.counts.pods} · 容器 {overview.result.counts.readyContainers}/{overview.result.counts.totalContainers} 就绪 · {overview.result.counts.runningContainers} 运行
            </p>
          ) : null}
          {entry?.result?.namespaces?.length || entry?.result?.workloads?.length || entry?.result?.pods?.length ? (
            <NavTree label="集群资源列表">
              {entry.result.namespaces?.map(namespace => <NamespaceBranch key={namespace.uid} remote={remote} device={device} namespace={namespace.name} open={open} />)}
              {entry.result.workloads?.map(workload => <WorkloadRow key={workload.uid} remote={remote} device={device} workload={workload} open={open} />)}
              {entry.result.pods?.map(pod => <PodRow key={pod.uid} remote={remote} device={device} pod={pod} open={open} />)}
            </NavTree>
          ) : null}
          {entry?.result?.services?.map(service => (
            <div className="remote-service-row" key={service.uid}>
              <Box size={14} aria-hidden="true" />
              <Tooltip content={service.name}>
                <span className="remote-service-name">{service.name}</span>
              </Tooltip>
              <small>{service.type}</small>
              <code>{service.clusterIP}</code>
            </div>
          ))}
          {entry?.result && !['namespaces', 'workloads', 'pods', 'services'].some(key => (entry.result![key as keyof typeof entry.result] as unknown[] | undefined)?.length) ? (
            <p className="muted-note">当前范围没有可读取的资源。</p>
          ) : null}
          {pageCursors.length > 1 || entry?.result?.nextContinue ? (
            <div className="remote-pagination">
              {pageCursors.length > 1 ? (
                <Button variant="quiet" size="sm" disabled={entry?.loading} onClick={() => void goPrevPage()}>
                  上一页
                </Button>
              ) : null}
              {entry?.result?.nextContinue ? (
                <Button variant="quiet" size="sm" disabled={entry?.loading} onClick={() => void goNextPage()}>
                  下一页
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>
    </>
  )
}
