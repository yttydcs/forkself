import { useState } from 'react'
import { Square, Trash2 } from 'lucide-react'
import { canDeleteRemoteSession } from './remote-contract'
import type { RemoteSession } from './remote-contract'
import { EnsureToastProvider, useToast } from './toast'
import type { RemoteWorkspace } from './use-remote-workspace'
import { ActionMenu, Button, ConfirmDialog } from './ui'
import type { ActionMenuItem } from './ui'
import { errorMessage } from './use-platform'

type RemoteSessionActionsProps = {
  remote: RemoteWorkspace
  session: RemoteSession
  inline?: boolean
  items?: ActionMenuItem[]
  label?: string
  className?: string
  showTooltip?: boolean
}

export function RemoteSessionActions(props: RemoteSessionActionsProps) {
  return (
    <EnsureToastProvider>
      <RemoteSessionActionsContent {...props} />
    </EnsureToastProvider>
  )
}

function RemoteSessionActionsContent({ remote, session, inline = false, items = [], label = '远程会话操作', className, showTooltip = true }: RemoteSessionActionsProps) {
  const toast = useToast()
  const [confirm, setConfirm] = useState<'end' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = session.status === 'active' || session.status === 'connecting'
  const deletable = canDeleteRemoteSession(session)
  const endLabel = session.kind === 'kubernetes_logs' ? '停止日志' : '结束终端'

  const choose = (action: 'end' | 'delete') => {
    setError(null)
    setConfirm(action)
  }

  async function submit() {
    if (busy || !confirm || !remote.enabled || confirm === 'delete' && !deletable || confirm === 'end' && !live) return
    const identity = remote.identity
    const client = remote.api
    const actionKind = confirm
    setBusy(true)
    setError(null)
    try {
      await (actionKind === 'delete' ? remote.deleteSession(session) : remote.endSession(session))
      if (client?.identityKey === identity) {
        toast.success(actionKind === 'delete' ? '会话记录已删除。' : `${endLabel}成功。`)
        setConfirm(null)
      }
    } catch (caught) {
      if (client?.identityKey === identity) setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const actions: ActionMenuItem[] = [
    ...items,
    ...(live ? [{ id: 'end', label: endLabel, icon: <Square size={13} />, danger: true, dividerBefore: items.length > 0, onSelect: () => choose('end') }] : []),
    ...(deletable ? [{ id: 'delete', label: '删除记录', icon: <Trash2 size={13} />, danger: true, dividerBefore: items.length > 0, onSelect: () => choose('delete') }] : []),
  ]

  return (
    <>
      {inline ? (
        <>
          {live ? <Button variant="quiet" className="icon-button" aria-label={endLabel} title={endLabel} disabled={!remote.enabled} onClick={() => choose('end')}><Square size={14} aria-hidden="true" /></Button> : null}
          {deletable ? <Button variant="quiet" className="icon-button" aria-label="删除记录" title="删除记录" disabled={!remote.enabled} onClick={() => choose('delete')}><Trash2 size={14} aria-hidden="true" /></Button> : null}
        </>
      ) : (
        <ActionMenu className={className} label={label} showTooltip={showTooltip} items={actions} />
      )}
      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm === 'delete' ? '删除记录？' : `${endLabel}？`}
        description={confirm === 'delete' ? `仅移除这条${session.kind === 'kubernetes_logs' ? '日志' : '终端'}记录。` : '这将结束当前的远程会话。'}
        confirmLabel={confirm === 'delete' ? '确认删除' : '确认结束'}
        variant="danger"
        busy={busy}
        disabled={!remote.enabled || (confirm === 'delete' ? !deletable : !live)}
        error={error}
        onCancel={() => setConfirm(null)}
        onConfirm={submit}
      >
        <p>{session.title}</p>
        {session.target ? <p className="muted-note">{session.target.namespace} / {session.target.podName} / {session.target.container}</p> : null}
      </ConfirmDialog>
    </>
  )
}
