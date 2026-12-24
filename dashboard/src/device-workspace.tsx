import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Boxes, Cable, Copy, Menu, Monitor, Pencil, Plus, RefreshCw, Search, Server, Trash2 } from 'lucide-react'
import type { PlatformApi } from './api'
import type { EnrollModalMode } from './dialogs'
import { deviceDescriptor, deviceTypeLabels, deviceTypes, normalizeDeviceEndpoint } from './device-resource-contract'
import type { Credential, DeviceInput, DeviceProfile, DeviceType } from './device-resource-contract'
import { DeviceIcon, deviceIcons } from './device-icon'
import { clusterReplicaSummary, MachineIcon } from './machine-icon'
import { DeviceCredentials } from './device-credentials'
import { FormField } from './form-controls'
import type { DeviceResource } from './machine-view'
import { MachineMetadataDialog } from './machine-metadata'
import { MachineSettingsDialog } from './machine-settings'
import { isMachineUpdating, resolveNodeVersionBadge, updateStatusLabel } from './node-update-helpers'
import { NavTree, NavTreeItem } from './nav-tree'
import { RailSearch, SectionRail } from './section-rail'
import { SelectControl } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine } from './types'
import { ActionMenu, Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, Tooltip } from './ui'
import { useProfileEditor } from './use-profile-editor'
import { errorMessage } from './use-platform'
import './private-profiles.css'

type Navigation = { kind: 'node'; resource: DeviceResource } | { kind: 'connection'; id: string } | { kind: 'enroll'; initialMode?: EnrollModalMode }
type DeviceModalMode = 'create' | 'edit' | null
function resourceKey(resource: DeviceResource) { return JSON.stringify(resource) }

export type DeviceWorkspaceProps = {
  api: PlatformApi
  active: boolean
  machines: Machine[]
  nodeTargetVersion?: string
  resource: DeviceResource
  onNodeSelect: (resource: DeviceResource) => void
  onEnroll?: (initialMode?: EnrollModalMode) => void
  onMachineUpdated?: (machine: Machine) => void
  onRefreshMachines?: (signal?: AbortSignal) => Promise<Machine[] | undefined>
  onConnectionSettings?: (device: DeviceProfile) => void
  onOpenConnection?: (device: DeviceProfile) => void
  onConnectionsChanged?: () => void
  onDirtyChange: (dirty: boolean) => void
  children: (navigationButton: ReactNode, nodeActive: boolean, context: {
    addDeviceAction: ReactNode
    editDescription: (machine: Machine) => void
    editCapacity?: (machine: Machine) => void
    connections: DeviceProfile[]
    connectionsLoading: boolean
    openConnection: (id: string) => void
  }) => ReactNode
}

export function DeviceWorkspace(props: DeviceWorkspaceProps) {
  return (
    <EnsureToastProvider>
      <DeviceWorkspaceContent {...props} />
    </EnsureToastProvider>
  )
}

function DeviceWorkspaceContent({
  api, active, machines, nodeTargetVersion, resource, onNodeSelect, onEnroll, onMachineUpdated, onRefreshMachines, onDirtyChange, children, onConnectionSettings, onOpenConnection, onConnectionsChanged,
}: DeviceWorkspaceProps) {
  const toast = useToast()
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const nameId = useId()
  const endpointId = useId()
  const usernameId = useId()
  const contextId = useId()
  const namespaceId = useId()
  const notesId = useId()

  const [connectionView, setConnectionView] = useState(false)
  const [deviceModalMode, setDeviceModalMode] = useState<DeviceModalMode>(null)
  const [discardModalOpen, setDiscardModalOpen] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; endpoint?: string }>({})
  const [credentialEntries, setCredentialEntries] = useState<Credential[]>([])
  const [filter, setFilter] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pendingSearchFocusRef = useRef(false)
  const [credentialDirty, setCredentialDirty] = useState(false)
  const [metadataDirty, setMetadataDirty] = useState(false)
  const [metadataMachineId, setMetadataMachineId] = useState<string | null>(null)
  const [settingsMachineId, setSettingsMachineId] = useState<string | null>(null)
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [pendingNavigation, setPendingNavigation] = useState<Navigation | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [credentialReset, setCredentialReset] = useState(0)
  const returnConnectionId = useRef<string | null>(null)

  const adapter = useMemo(() => ({
    empty: { name: '', type: 'ssh', endpoint: '', notes: '' } as DeviceInput,
    list: (signal: AbortSignal) => api.deviceResources(signal),
    detail: (id: string, signal: AbortSignal) => api.deviceResource(id, signal),
    draft: (entry: DeviceProfile & { notes: string }): DeviceInput => ({
      name: entry.name,
      type: entry.type,
      endpoint: entry.endpoint,
      username: entry.username,
      context: entry.context,
      namespace: entry.namespace,
      credentialId: entry.credentialId,
      notes: entry.notes,
    }),
    save: (draft: DeviceInput, id: string | null, version: number | null, signal: AbortSignal) => {
      if (!draft.name.trim()) throw new Error('请填写设备名称。')
      const input = {
        name: draft.name,
        type: draft.type,
        endpoint: normalizeDeviceEndpoint(draft.type, draft.endpoint),
        notes: draft.notes,
        credentialId: draft.credentialId,
        ...(draft.type === 'ssh' ? { username: draft.username } : {}),
        ...(draft.type === 'kubernetes' ? { context: draft.context, namespace: draft.namespace } : {}),
      }
      return id ? api.updateDeviceResource(id, { ...input, expectedVersion: version! }, signal) : api.createDeviceResource(input, signal)
    },
    remove: async (id: string, version: number, signal: AbortSignal) => {
      try {
        await api.deleteDeviceResource(id, version, signal)
      } catch (caught) {
        if (!signal.aborted) setDeleteError(errorMessage(caught))
        throw caught
      }
    },
  }), [api])

  // Flat navigation only lists metadata. Detail and secrets remain explicit.
  const editor = useProfileEditor(api, adapter, active)
  const externalDirty = editor.dirty || editor.busy || credentialDirty
  const externalDirtyRef = useRef(externalDirty)
  externalDirtyRef.current = externalDirty
  const lastPropResourceKey = useRef(resourceKey(resource))
  const committedResourceKey = useRef(resourceKey(resource))

  useEffect(() => { onDirtyChange(externalDirty || metadataDirty || settingsDirty) }, [externalDirty, metadataDirty, settingsDirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  useEffect(() => {
    setConnectionView(false)
    setDeviceModalMode(null)
    setDiscardModalOpen(false)
    setFieldErrors({})
    setCredentialEntries([])
    setMetadataMachineId(null)
    setSettingsMachineId(null)
    setPendingNavigation(null)
    setDeleteOpen(false)
    setDeleteError(null)
    returnConnectionId.current = null
  }, [api, identity])

  useEffect(() => {
    const key = resourceKey(resource)
    if (lastPropResourceKey.current === key) return
    lastPropResourceKey.current = key
    if (key === committedResourceKey.current) {
      setPendingNavigation(current => (current?.kind === 'node' ? null : current))
      return
    }
    if (externalDirtyRef.current) {
      setPendingNavigation({ kind: 'node', resource })
    } else {
      committedResourceKey.current = key
      setConnectionView(false)
      setDeviceModalMode(null)
      setDrawer(false)
    }
  }, [resource])

  useEffect(() => { if (!active) setDrawer(false) }, [active])
  useEffect(() => {
    if (!railCollapsed && pendingSearchFocusRef.current) {
      pendingSearchFocusRef.current = false
      searchInputRef.current?.focus({ preventScroll: true })
    }
  }, [railCollapsed])

  const loadCredentialOptions = useCallback(async (signal?: AbortSignal) => {
    if (!active || !api.accountVerified || api.hasLegacyCredential) return
    try {
      const result = await api.credentials(signal)
      if (!signal?.aborted && api.identityKey === identity) setCredentialEntries(result.entries)
    } catch {
      // Non-blocking for device form; DeviceCredentials handles explicit errors.
    }
  }, [active, api, identity])

  useEffect(() => {
    if (!deviceModalMode) return
    const controller = new AbortController()
    void loadCredentialOptions(controller.signal)
    return () => controller.abort()
  }, [deviceModalMode, loadCredentialOptions])

  const markCredentialDirty = useCallback((value: boolean) => setCredentialDirty(value), [])
  const markMetadataDirty = useCallback((value: boolean) => setMetadataDirty(value), [])
  const markSettingsDirty = useCallback((value: boolean) => setSettingsDirty(value), [])

  function applyNavigation(next: Navigation, discard = false) {
    if (discard) {
      editor.clearSelection()
      setCredentialDirty(false)
      setCredentialReset(value => value + 1)
    }
    setDrawer(false)
    setDeviceModalMode(null)
    setDiscardModalOpen(false)
    setDeleteOpen(false)
    setDeleteError(null)
    setPendingNavigation(null)
    setFieldErrors({})
    if (next.kind === 'connection') {
      editor.select(next.id, true)
      setConnectionView(true)
    } else if (next.kind === 'node') {
      const nextKey = resourceKey(next.resource)
      committedResourceKey.current = nextKey
      lastPropResourceKey.current = nextKey
      setConnectionView(false)
      onNodeSelect(next.resource)
    } else {
      onEnroll?.(next.initialMode)
    }
  }

  function navigate(next: Navigation) {
    if (editor.busy) return
    if (next.kind === 'connection' && connectionView && next.id === editor.selectedId) { setDrawer(false); return }
    if (next.kind === 'node' && !connectionView && resourceKey(next.resource) === resourceKey(resource)) { setDrawer(false); return }
    if (externalDirty) setPendingNavigation(next)
    else applyNavigation(next)
  }

  function openCreateModal() {
    if (editor.busy) return
    setDrawer(false)
    if (api.hasLegacyCredential) {
      editor.clearSelection()
      setConnectionView(true)
      return
    }
    if (externalDirty) {
      // Prompt discard first if another form has dirty edits.
      setPendingNavigation({ kind: 'node', resource })
      return
    }
    returnConnectionId.current = connectionView ? editor.selectedId : null
    editor.select(null, true)
    setFieldErrors({})
    setDeviceModalMode('create')
  }

  function openEditModal() {
    if (!selected || editor.busy || editor.detailLoading || editor.version === null) return
    setFieldErrors({})
    setDeviceModalMode('edit')
  }

  function closeDeviceModalNow() {
    const restoreId = deviceModalMode === 'create' ? returnConnectionId.current : editor.selectedId
    returnConnectionId.current = null
    setDeviceModalMode(null)
    setDiscardModalOpen(false)
    setFieldErrors({})
    if (restoreId && connectionView) editor.select(restoreId, true)
    else editor.clearSelection()
  }

  function requestCloseDeviceModal() {
    if (editor.busy) return
    if (editor.dirty) setDiscardModalOpen(true)
    else closeDeviceModalNow()
  }

  function handleTypeChange(nextType: DeviceType) {
    editor.update({
      type: nextType,
      ...(nextType !== 'ssh' ? { username: undefined } : {}),
      ...(nextType !== 'kubernetes' ? { context: undefined, namespace: undefined } : {}),
    })
    setFieldErrors(prev => (prev.endpoint ? { ...prev, endpoint: undefined } : prev))
  }

  async function handleDeviceSubmit(event: FormEvent) {
    event.preventDefault()
    if (editor.busy || editor.detailLoading) return
    const nextErrors: { name?: string; endpoint?: string } = {}
    if (!editor.draft.name.trim()) nextErrors.name = '请填写设备名称。'
    try {
      normalizeDeviceEndpoint(editor.draft.type, editor.draft.endpoint)
    } catch (caught) {
      nextErrors.endpoint = errorMessage(caught)
    }
    if (nextErrors.name || nextErrors.endpoint) {
      setFieldErrors(nextErrors)
      return
    }
    setFieldErrors({})
    const wasCreate = deviceModalMode === 'create'
    const ok = await editor.save()
    if (ok) {
      returnConnectionId.current = null
      setDeviceModalMode(null)
      setConnectionView(true)
      toast.success(wasCreate ? '连接设备已登记。' : '连接设备已更新。')
      onConnectionsChanged?.()
    }
  }

  async function handleBindCredential(nextCredentialId: string) {
    if (!selected || editor.busy || editor.version === null) return
    const normalized = nextCredentialId || undefined
    if ((editor.draft.credentialId ?? undefined) === normalized) return
    const ok = await editor.save({ ...editor.draft, credentialId: normalized })
    if (ok) {
      toast.success(normalized ? '已关联连接凭据。' : '已解除凭据关联。')
      onConnectionsChanged?.()
    }
  }

  async function handleCopyDescriptor(device: DeviceProfile) {
    try {
      await navigator.clipboard.writeText(deviceDescriptor(device))
      toast.success('连接资料已复制。')
    } catch {
      toast.error('剪贴板不可用，请手动复制。')
    }
  }

  async function handleConfirmDelete() {
    if (!selected || editor.busy) return
    if (editor.version === null) {
      setDeleteError('尚未获取到最新资源版本，请刷新后重试。')
      return
    }
    setDeleteError(null)
    const ok = await editor.remove()
    if (ok) {
      setDeleteOpen(false)
      setConnectionView(false)
      toast.success('连接设备已删除。')
      onConnectionsChanged?.()
    } else {
      editor.setError(null)
    }
  }

  const addDeviceAction = (
    <ActionMenu
      label="添加设备"
      showTooltip={false}
      icon={<Plus size={16} />}
      items={[
        ...(onEnroll ? [
          { id: 'node', label: '接入 Node 机器', icon: <Monitor size={15} />, disabled: editor.busy, onSelect: () => navigate({ kind: 'enroll', initialMode: 'node' }) },
          { id: 'k8s-node', label: '创建 K8s 常用节点', icon: <Server size={15} />, disabled: editor.busy, onSelect: () => navigate({ kind: 'enroll', initialMode: 'k8s-node' }) },
          { id: 'cluster', label: '创建 K8s 弹性计划', icon: <Boxes size={15} />, disabled: editor.busy, onSelect: () => navigate({ kind: 'enroll', initialMode: 'cluster' }) },
        ] : []),
        { id: 'connection', label: '登记连接设备', icon: <Cable size={15} />, disabled: editor.busy, onSelect: openCreateModal },
      ]}
    />
  )

  const query = filter.trim().toLocaleLowerCase()
  const rows = [
    ...machines.filter(machine => `${machine.name} ${machine.description ?? ''}`.toLocaleLowerCase().includes(query)).map(machine => ({ key: `node:${machine.id}`, name: machine.name, machine })),
    ...editor.entries.filter(entry => `${entry.name} ${entry.endpoint}`.toLocaleLowerCase().includes(query)).map(entry => ({ key: `connection:${entry.id}`, name: entry.name, entry })),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))

  const allDeviceRows = [
    ...machines.map(machine => ({ key: `node:${machine.id}`, name: machine.name, machine })),
    ...editor.entries.map(entry => ({ key: `connection:${entry.id}`, name: entry.name, entry })),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))

  const collapsedNavigation = (
    <>
      <button
        type="button"
        className="rail-collapsed-icon"
        aria-label="展开并搜索设备"
        onClick={() => {
          pendingSearchFocusRef.current = true
          setRailCollapsed(false)
        }}
      >
        <Search size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`rail-collapsed-icon${!connectionView && resource.kind === 'machines' ? ' resource-selected' : ''}`}
        aria-label="机器概览"
        aria-current={!connectionView && resource.kind === 'machines' ? 'page' : undefined}
        disabled={editor.busy}
        onClick={() => navigate({ kind: 'node', resource: { kind: 'machines' } })}
      >
        <Monitor size={16} aria-hidden="true" />
      </button>
      {allDeviceRows.length > 0 ? <div className="rail-collapsed-divider" aria-hidden="true" /> : null}
      {allDeviceRows.map(row => {
        if ('machine' in row) {
          const machine = row.machine
          const selectedRow = !connectionView && resource.kind === 'machine' && resource.machineId === machine.id
          const status = machine.revoked ? '已撤销' : machine.online ? '在线' : '离线'
          const replicaSummary = clusterReplicaSummary(machine)
          const k8sNodeSummary = machine.k8sNodeConfig ? `K8s 常驻 · ${machine.k8sNodeConfig.storageSizeGiB} GiB` : null
          const subSummary = replicaSummary ?? k8sNodeSummary
          const kindText = machine.kind === 'kubernetes_cluster' ? '弹性计划' : machine.k8sNodeConfig ? 'K8s 常用节点' : 'Node'
          return (
            <button
              key={row.key}
              type="button"
              className={`rail-collapsed-icon${selectedRow ? ' resource-selected' : ''}`}
              aria-label={`${machine.name} ${kindText} · ${subSummary ?? status}`}
              aria-current={selectedRow ? 'page' : undefined}
              disabled={editor.busy}
              onClick={() => navigate({ kind: 'node', resource: resource.kind === 'machine' && resource.machineId === machine.id ? resource : { kind: 'machine', machineId: machine.id } })}
            >
              <span className={`machine-node-icon${machine.online && !machine.revoked ? ' online' : ''}`}>
                <MachineIcon os={machine.os} kind={machine.kind} size={16} />
                <i aria-hidden="true" />
              </span>
            </button>
          )
        }
        const entry = row.entry
        const selectedRow = connectionView && entry.id === editor.selectedId
        return (
          <button
            key={row.key}
            type="button"
            className={`rail-collapsed-icon${selectedRow ? ' resource-selected' : ''}`}
            aria-label={`${entry.name} ${deviceTypeLabels[entry.type]}`}
            aria-current={selectedRow ? 'page' : undefined}
            disabled={editor.busy}
            onClick={() => navigate({ kind: 'connection', id: entry.id })}
          >
            <DeviceIcon type={entry.type} size={16} />
          </button>
        )
      })}
    </>
  )

  const navigation = (mobile = false) => (
    <SectionRail
      ariaLabel="设备导航"
      mobile={mobile}
      collapsed={mobile ? false : railCollapsed}
      onToggleCollapse={mobile ? undefined : () => setRailCollapsed(current => !current)}
      collapseLabel={{ expand: '展开设备导航', collapse: '收起设备导航' }}
      className="profile-device-navigation"
      header={
        <>
          <div className="device-navigation-top">
            <Button
              variant="quiet"
              className={!connectionView && resource.kind === 'machines' ? 'context-active' : ''}
              aria-current={!connectionView && resource.kind === 'machines' ? 'page' : undefined}
              disabled={editor.busy}
              onClick={() => navigate({ kind: 'node', resource: { kind: 'machines' } })}
            >
              <Monitor size={16} aria-hidden="true" />
              <span>机器概览</span>
            </Button>
            {addDeviceAction}
          </div>
          <RailSearch
            ariaLabel="搜索设备"
            placeholder="搜索设备…"
            value={filter}
            onChange={setFilter}
            inputRef={mobile ? undefined : searchInputRef}
          />
        </>
      }
      collapsedContent={collapsedNavigation}
    >
      <NavTree label="设备列表" disabled={editor.busy}>
        {rows.map(row => {
          if ('machine' in row) {
            const machine = row.machine
            const selectedRow = !connectionView && resource.kind === 'machine' && resource.machineId === machine.id
            const status = machine.revoked ? '已撤销' : machine.online ? '在线' : '离线'
            const replicaSummary = clusterReplicaSummary(machine)
            const k8sNodeSummary = machine.k8sNodeConfig ? `K8s 常驻 · ${machine.k8sNodeConfig.storageSizeGiB} GiB` : null
            const subSummary = replicaSummary ?? k8sNodeSummary
            const kindText = machine.kind === 'kubernetes_cluster' ? '弹性计划' : machine.k8sNodeConfig ? 'K8s 常用节点' : 'Node'
            const updatingLabel = isMachineUpdating(machine) ? updateStatusLabel(machine.updateStatus) : null
            const versionBadge = resolveNodeVersionBadge(machine, nodeTargetVersion)
            return (
              <NavTreeItem
                key={row.key}
                nodeKey={row.key}
                label={machine.name}
                ariaLabel={`${machine.name} ${kindText} · ${subSummary ?? status}`}
                icon={
                  <span className={`machine-node-icon${machine.online && !machine.revoked ? ' online' : ''}`}>
                    <MachineIcon os={machine.os} kind={machine.kind} size={16} />
                    <i aria-hidden="true" />
                  </span>
                }
                meta={
                  subSummary ? (
                    <span className="device-entry-cluster-meta">{subSummary}</span>
                  ) : !machine.online || machine.revoked ? (
                    <span className="machine-state-tag" aria-hidden="true">{status}</span>
                  ) : updatingLabel ? (
                    <span className="machine-state-tag machine-state-tag-updating" aria-hidden="true">更新中</span>
                  ) : versionBadge.kind === 'available' ? (
                    <span className="machine-state-tag machine-state-tag-upgradable" aria-hidden="true">可更新</span>
                  ) : versionBadge.kind === 'different' ? (
                    <span className="machine-state-tag" aria-hidden="true">{versionBadge.label}</span>
                  ) : undefined
                }
                selected={selectedRow}
                disabled={editor.busy}
                onSelect={() => navigate({ kind: 'node', resource: resource.kind === 'machine' && resource.machineId === machine.id ? resource : { kind: 'machine', machineId: machine.id } })}
              />
            )
          }
          const entry = row.entry
          const selectedRow = connectionView && entry.id === editor.selectedId
          return (
            <NavTreeItem
              key={row.key}
              nodeKey={row.key}
              label={entry.name}
              ariaLabel={`${entry.name} ${deviceTypeLabels[entry.type]}`}
              icon={<DeviceIcon type={entry.type} size={15} />}
              selected={selectedRow}
              disabled={editor.busy}
              onSelect={() => navigate({ kind: 'connection', id: entry.id })}
            />
          )
        })}
      </NavTree>
      {editor.error && !connectionView && !deviceModalMode ? (
        <Notice tone="error">{editor.error}<Button size="sm" variant="quiet" onClick={editor.reload}>重新载入</Button></Notice>
      ) : null}
      {!rows.length && !editor.loading ? <p className="rail-hint">{query ? '未找到设备。' : '尚未添加设备。'}</p> : null}
    </SectionRail>
  )

  const navigationButton = <Button variant="quiet" className="icon-button mobile-only-btn" aria-label="打开设备导航" onClick={() => setDrawer(true)}><Menu size={18} aria-hidden="true" /></Button>
  const selected = editor.entries.find(entry => entry.id === editor.selectedId)
  const type = editor.draft.type
  const metadataMachine = machines.find(machine => machine.id === metadataMachineId)
  const settingsMachine = machines.find(machine => machine.id === settingsMachineId)
  const isCreate = deviceModalMode === 'create'

  return <>
    {navigation()}
    <div className="device-node-content" hidden={connectionView}>
      {children(navigationButton, active && !connectionView, {
        addDeviceAction,
        editDescription: machine => setMetadataMachineId(machine.id),
        editCapacity: onRefreshMachines ? machine => setSettingsMachineId(machine.id) : undefined,
        connections: editor.entries,
        connectionsLoading: editor.loading,
        openConnection: id => navigate({ kind: 'connection', id }),
      })}
    </div>
    <main className="module-main device-connection-main" aria-label="连接设备" hidden={!connectionView}>
      <header className="module-toolbar device-connection-header">
        <div className="device-connection-heading">
          {navigationButton}
          {selected ? <span className="device-connection-icon"><DeviceIcon type={selected.type} size={16} /></span> : null}
          {selected?.name ? <Tooltip content={selected.name}><h1>{selected.name}</h1></Tooltip> : <h1>连接设备</h1>}
        </div>
        <div className="module-toolbar-actions">
          {selected && (selected.type === 'ssh' || selected.type === 'kubernetes') ? (
            <>
              {onOpenConnection ? (
                <Button variant="primary" size="sm" disabled={externalDirty || editor.busy} onClick={() => onOpenConnection(selected)}>
                  {selected.type === 'ssh' ? '打开终端' : '打开集群'}
                </Button>
              ) : null}
              {onConnectionSettings ? (
                <Button variant="quiet" size="sm" disabled={externalDirty || editor.busy} onClick={() => onConnectionSettings(selected)}>
                  连接设置
                </Button>
              ) : null}
            </>
          ) : null}
          {selected ? (
            <>
              <Button variant="quiet" size="sm" disabled={editor.busy || editor.detailLoading || editor.version === null} onClick={openEditModal}>
                <Pencil size={14} aria-hidden="true" />编辑
              </Button>
              <Button variant="quiet" size="sm" disabled={editor.busy} onClick={() => void handleCopyDescriptor(selected)}>
                <Copy size={14} aria-hidden="true" />复制连接资料
              </Button>
              <Tooltip content="删除连接设备">
                <Button variant="quiet" className="icon-button" aria-label="删除连接设备" disabled={editor.busy} onClick={() => { setDeleteError(null); setDeleteOpen(true) }}>
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </Tooltip>
            </>
          ) : null}
          <Tooltip content="刷新">
            <Button variant="quiet" className="icon-button" aria-label="刷新连接设备" disabled={externalDirty || editor.loading} onClick={editor.refresh}>
              <RefreshCw size={16} aria-hidden="true" />
            </Button>
          </Tooltip>
          {addDeviceAction}
        </div>
      </header>
      {api.hasLegacyCredential ? (
        <div className="module-empty"><h2>连接资料属于个人账户</h2><p>请在账户页面使用邮箱登录。</p></div>
      ) : (
        <div className="device-connection-scroll">
          <div className="profile-body device-connection-body">
            {editor.error && !deviceModalMode ? (
              <Notice tone="error">{editor.error}<Button variant="quiet" size="sm" onClick={editor.reload}>重新载入</Button></Notice>
            ) : null}
            {selected ? (
              <>
                <section className="machine-section" aria-label="连接信息">
                  <div className="machine-section-head">
                    <h3>连接信息</h3>
                  </div>
                  <div className="machine-card-panel">
                    <dl className="machine-kv-list">
                      <div className="machine-kv-row"><dt>设备类型</dt><dd className="machine-kv-inline"><span className="device-type-icon"><DeviceIcon type={selected.type} size={15} /></span><span>{deviceTypeLabels[selected.type]}</span></dd></div>
                      <div className="machine-kv-row"><dt>连接端点</dt><dd className="mono">{selected.endpoint}</dd></div>
                      {selected.type === 'ssh' ? <div className="machine-kv-row"><dt>用户名</dt><dd>{selected.username || '未指定'}</dd></div> : null}
                      {selected.type === 'kubernetes' ? (
                        <>
                          <div className="machine-kv-row"><dt>Context</dt><dd>{selected.context || '默认'}</dd></div>
                          <div className="machine-kv-row"><dt>Namespace</dt><dd>{selected.namespace || '默认'}</dd></div>
                        </>
                      ) : null}
                      <div className="machine-kv-row"><dt>描述</dt><dd className={editor.draft.notes ? 'machine-kv-prewrap' : 'muted-note'}>{editor.detailLoading ? '正在加载…' : (editor.draft.notes || '未填写')}</dd></div>
                    </dl>
                  </div>
                </section>
                <DeviceCredentials
                  key={`${credentialReset}:${selected.id}`}
                  api={api}
                  active={active && connectionView}
                  credentialId={selected.credentialId}
                  disabled={editor.busy || editor.detailLoading || editor.version === null}
                  onSelect={id => void handleBindCredential(id)}
                  onDirtyChange={markCredentialDirty}
                  onEntriesChanged={() => { void loadCredentialOptions() }}
                />
              </>
            ) : editor.loading ? (
              <p className="muted-note" role="status">正在读取连接设备…</p>
            ) : (
              <div className="empty-panel">
                <p>选择左侧连接设备查看详情，或登记新的连接设备。</p>
                <Button variant="primary" size="sm" onClick={openCreateModal}><Plus size={14} aria-hidden="true" />登记连接设备</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </main>

    {deviceModalMode && active ? (
      <Modal title={isCreate ? '登记连接设备' : '编辑连接设备'} close={requestCloseDeviceModal} preventClose={editor.busy}>
        <form className="dialog-body" onSubmit={event => void handleDeviceSubmit(event)}>
          <FormField label="设备名称" required error={fieldErrors.name} htmlFor={nameId}>
            <input
              id={nameId}
              autoFocus
              value={editor.draft.name}
              disabled={editor.busy || editor.detailLoading}
              onChange={event => {
                setFieldErrors(prev => (prev.name ? { ...prev, name: undefined } : prev))
                editor.update({ name: event.target.value })
              }}
            />
          </FormField>

          <FormField label="设备类型" className="field-block">
            <SelectControl
              label="设备类型"
              value={type}
              disabled={editor.busy || editor.detailLoading}
              options={deviceTypes.map(value => {
                const Icon = deviceIcons[value]
                return { value, label: deviceTypeLabels[value], icon: <Icon size={15} aria-hidden="true" /> }
              })}
              onChange={handleTypeChange}
            />
          </FormField>

          <FormField
            label="连接端点"
            required
            error={fieldErrors.endpoint}
            hint={type === 'ssh' ? '支持 host 或 ssh://host:22' : type === 'kubernetes' ? '例如 https://cluster.example' : undefined}
            htmlFor={endpointId}
          >
            <input
              id={endpointId}
              placeholder={type === 'ssh' ? 'host 或 ssh://host:22' : type === 'kubernetes' ? 'https://cluster.example' : '协议://地址'}
              autoComplete="off"
              value={editor.draft.endpoint}
              disabled={editor.busy || editor.detailLoading}
              onChange={event => {
                setFieldErrors(prev => (prev.endpoint ? { ...prev, endpoint: undefined } : prev))
                editor.update({ endpoint: event.target.value })
              }}
            />
          </FormField>

          {type === 'ssh' ? (
            <FormField label="用户名（可选）" htmlFor={usernameId}>
              <input
                id={usernameId}
                autoComplete="off"
                value={editor.draft.username ?? ''}
                disabled={editor.busy || editor.detailLoading}
                onChange={event => editor.update({ username: event.target.value })}
              />
            </FormField>
          ) : null}

          {type === 'kubernetes' ? (
            <div className="profile-fields">
              <FormField label="Context（可选）" htmlFor={contextId}>
                <input
                  id={contextId}
                  value={editor.draft.context ?? ''}
                  disabled={editor.busy || editor.detailLoading}
                  onChange={event => editor.update({ context: event.target.value })}
                />
              </FormField>
              <FormField label="Namespace（可选）" htmlFor={namespaceId}>
                <input
                  id={namespaceId}
                  value={editor.draft.namespace ?? ''}
                  disabled={editor.busy || editor.detailLoading}
                  onChange={event => editor.update({ namespace: event.target.value })}
                />
              </FormField>
            </div>
          ) : null}

          <FormField label="关联凭据（可选）" className="field-block">
            <SelectControl
              label="关联凭据"
              placeholder="不关联"
              value={editor.draft.credentialId ?? ''}
              disabled={editor.busy || editor.detailLoading}
              options={[{ value: '', label: '不关联' }, ...credentialEntries.map(entry => ({ value: entry.id, label: entry.name }))]}
              onChange={value => editor.update({ credentialId: value || undefined })}
            />
          </FormField>

          <FormField label="描述" htmlFor={notesId}>
            <textarea
              id={notesId}
              value={editor.draft.notes}
              disabled={editor.busy || editor.detailLoading}
              onChange={event => editor.update({ notes: event.target.value })}
            />
          </FormField>

          {editor.error ? (
            <Notice tone="error">
              {editor.error}
              {!isCreate ? <Button variant="quiet" size="sm" disabled={editor.busy} onClick={editor.reload}>重新载入</Button> : null}
            </Notice>
          ) : null}

          <div className="dialog-actions">
            <Button variant="quiet" disabled={editor.busy} onClick={requestCloseDeviceModal}>取消</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={editor.busy || editor.detailLoading || (!isCreate && !editor.dirty)}
            >
              {editor.busy ? '保存中…' : '保存'}
            </Button>
          </div>
        </form>
      </Modal>
    ) : null}

    {metadataMachine ? <MachineMetadataDialog key={metadataMachine.id} api={api} machine={metadataMachine} active={active} onDirtyChange={markMetadataDirty} onSaved={machine => onMachineUpdated?.(machine)} close={() => setMetadataMachineId(null)} /> : null}
    {settingsMachine && onRefreshMachines ? <MachineSettingsDialog key={settingsMachine.id} api={api} machine={settingsMachine} active={active} onRefresh={onRefreshMachines} onDirtyChange={markSettingsDirty} close={() => setSettingsMachineId(null)} /> : null}
    {drawer && active ? <Modal title="设备导航" className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>{navigation(true)}</Modal> : null}
    {discardModalOpen && active ? <DiscardConfirmDialog onCancel={() => setDiscardModalOpen(false)} onConfirm={closeDeviceModalNow} /> : null}
    {editor.pending && active ? <DiscardConfirmDialog onCancel={() => editor.setPending(null)} onConfirm={editor.discardPending} /> : null}
    {pendingNavigation && active ? <DiscardConfirmDialog onCancel={() => setPendingNavigation(null)} onConfirm={() => applyNavigation(pendingNavigation, true)} /> : null}
    <ConfirmDialog
      open={deleteOpen && active}
      title="删除连接设备？"
      description={selected ? `将删除「${selected.name}」的登记资料，不会影响关联凭据。` : '只删除登记资料。'}
      confirmLabel="确认删除"
      variant="danger"
      busy={editor.busy}
      error={deleteError}
      onCancel={() => setDeleteOpen(false)}
      onConfirm={handleConfirmDelete}
    />
  </>
}
