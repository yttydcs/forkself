import { useState } from 'react'
import { Boxes, Plus, Settings2, SquareTerminal } from 'lucide-react'
import type { DeviceProfile } from './device-resource-contract'
import { remoteQueryKey } from './use-remote-workspace'
import type { RemoteWorkspace } from './use-remote-workspace'
import { ActionMenu, Button } from './ui'
import type { Resource } from './workspace-state'
import { ClusterBranch, remoteOpenItems } from './kubernetes-workspace'
import type { RemoteBranchExpansion, RemoteDrag, RemoteOpen } from './kubernetes-workspace'
import { errorMessage } from './use-platform'
import { remoteSessionLabel } from './remote-session-label'
import { RemoteSessionActions } from './remote-session-actions'
import { NavTreeItem } from './nav-tree'

export function RemoteResourceTree({
  remote, selected, open, drag, search = '', collapsed = false, expand,
  foldedDevices, expandedClusters, onToggleDevice, onToggleCluster,
}: {
  remote: RemoteWorkspace
  selected?: Resource
  open: RemoteOpen
  drag?: RemoteDrag
  search?: string
  collapsed?: boolean
  expand?: () => void
  foldedDevices?: ReadonlySet<string>
  expandedClusters?: ReadonlySet<string>
  onToggleDevice?: (id: string) => void
  onToggleCluster?: (id: string) => void
}) {
  const query = search.trim().toLocaleLowerCase()
  if (!remote.api?.currentUser || remote.api.hasLegacyCredential) return null
  const devices = remote.devices.filter(device => {
    if (!query) return true
    if (`${device.name} ${device.endpoint}`.toLocaleLowerCase().includes(query)) return true
    if (remote.sessions.some(session => session.deviceId === device.id && [session.title, remoteSessionLabel(session)].join(' ').toLocaleLowerCase().includes(query))) return true
    if (device.type === 'kubernetes') {
      const namespaces = remote.queries[remoteQueryKey(device.id, 'namespaces')]?.result?.namespaces ?? []
      return namespaces.some(ns =>
        ns.name.toLocaleLowerCase().includes(query) ||
        Boolean(remote.queries[remoteQueryKey(device.id, 'workloads', ns.name)]?.result?.workloads?.some(w => w.name.toLocaleLowerCase().includes(query))),
      )
    }
    return false
  })

  return (
    <div className={`remote-resource-tree${collapsed ? ' is-collapsed' : ''}`} hidden={!remote.enabled}>
      {!collapsed && remote.error ? (
        <div className="remote-tree-error" role="alert">
          {remote.error}
          <Button size="sm" variant="quiet" onClick={remote.refresh}>重试</Button>
        </div>
      ) : null}
      {devices.map(device => collapsed ? (
        device.type === 'kubernetes' ? (
          <button
            key={device.id}
            type="button"
            className={`rail-collapsed-icon${selected?.kind === 'kubernetes' && selected.deviceId === device.id ? ' resource-selected' : ''}`}
            aria-label={device.name}
            aria-current={selected?.kind === 'kubernetes' && selected.deviceId === device.id ? 'page' : undefined}
            onClick={() => open({ kind: 'kubernetes', deviceId: device.id })}
          >
            <Boxes size={16} aria-hidden="true" />
          </button>
        ) : (
          <button
            key={device.id}
            type="button"
            className="rail-collapsed-icon"
            aria-label={`展开 ${device.name}`}
            onClick={expand}
          >
            <SquareTerminal size={16} aria-hidden="true" />
          </button>
        )
      ) : device.type === 'ssh' ? (
        <SshBranch key={device.id} remote={remote} device={device} selected={selected} open={open} drag={drag} search={query}
          expansion={onToggleDevice ? { expanded: !foldedDevices?.has(device.id), toggle: () => onToggleDevice(device.id) } : undefined} />
      ) : (
        <ClusterBranch key={device.id} remote={remote} device={device} selected={selected} search={query} open={open} drag={drag}
          expansion={onToggleCluster ? { expanded: Boolean(expandedClusters?.has(device.id)), toggle: () => onToggleCluster(device.id) } : undefined} />
      ))}
    </div>
  )
}

function SshBranch({ remote, device, selected, open, drag, search, expansion }: {
  remote: RemoteWorkspace
  device: DeviceProfile
  selected?: Resource
  open: RemoteOpen
  drag?: RemoteDrag
  search: string
  expansion?: RemoteBranchExpansion
}) {
  const [expanded, setExpanded] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Revealing a newly opened terminal or an error must not edit the saved folds.
  const isExpanded = Boolean(search) || (expanded ?? expansion?.expanded ?? true)
  const sessions = remote.sessions.filter(
    session =>
      session.deviceId === device.id &&
      session.kind === 'ssh' &&
      (!search || [session.title, remoteSessionLabel(session)].join(' ').toLocaleLowerCase().includes(search) || device.name.toLocaleLowerCase().includes(search)),
  )

  async function start() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const session = await remote.start(device, 'ssh')
      open({ kind: 'terminal', sessionId: session.id }, 'tab')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setExpanded(expansion?.expanded ? undefined : true)
      setBusy(false)
    }
  }

  return (
    <NavTreeItem
      nodeKey={`ssh:${device.id}`}
      emphasis="root"
      label={device.name}
      icon={<SquareTerminal size={16} aria-hidden="true" />}
      expandable
      expanded={isExpanded}
      expandToggleDisabled={Boolean(search)}
      onToggle={() => {
        if (!expansion) setExpanded(!isExpanded)
        else {
          setExpanded(undefined)
          if (expansion.expanded === isExpanded) expansion.toggle()
        }
      }}
      actions={
        <>
          <Button variant="quiet" className="icon-button" aria-label={`${device.name} 新建终端`} disabled={busy} onClick={() => void start()}>
            <Plus size={14} aria-hidden="true" />
          </Button>
          <ActionMenu
            label={`${device.name} SSH 操作`}
            showTooltip={false}
            items={[{ id: 'settings', label: '连接设置', icon: <Settings2 size={13} />, onSelect: () => remote.configure(device) }]}
          />
        </>
      }
    >
      {error ? <p className="remote-tree-error" role="alert">{error}</p> : null}
      {sessions.map(session => {
        const resource = { kind: 'terminal' as const, sessionId: session.id }
        return (
          <NavTreeItem
            key={session.id}
            nodeKey={`terminal:${session.id}`}
            label={remoteSessionLabel(session)}
            ariaLabel={`${remoteSessionLabel(session)} · ${session.title} · ${session.id}`}
            icon={<SquareTerminal size={13} aria-hidden="true" />}
            selected={selected?.kind === 'terminal' && selected.sessionId === session.id}
            onSelect={() => open(resource)}
            draggable={Boolean(drag)}
            onDragStart={event => drag?.(event, resource)}
            meta={
              <span
                className={`remote-dot ${session.status === 'active' ? 'ready' : session.status === 'connecting' ? 'pending' : session.status === 'failed' || session.status === 'lost' ? 'warning' : 'unknown'}`}
                role="img"
                aria-label={session.status === 'active' ? '已连接' : session.status === 'connecting' ? '连接中' : session.status === 'closed' ? '已结束' : '连接失败'}
              />
            }
            actions={<RemoteSessionActions remote={remote} session={session} label={`${session.title} 操作`} showTooltip={false} items={remoteOpenItems(resource, open)} />}
          />
        )
      })}
      {!sessions.length ? <Button variant="quiet" size="sm" className="nav-tree-inline-action" disabled={busy} onClick={() => void start()}>新建终端</Button> : null}
    </NavTreeItem>
  )
}
