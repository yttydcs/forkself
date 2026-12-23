import { useState } from 'react'
import type { Session } from './types'
import { ConfirmDialog } from './ui'
import { errorMessage } from './use-platform'

export function ResidentManagementDialog({ session, current, ownerId, onSubmit, onClose }: {
  session: Session
  current?: Session
  ownerId?: string
  onSubmit: (sessionId: string, enabled: boolean) => Promise<void>
  onClose: () => void
}) {
  const enabled = !session.residentManagement
  const changed = !current || current.id !== session.id || current.ownerId !== ownerId ||
    current.residentAgentId !== session.residentAgentId ||
    Boolean(current.residentManagement) !== Boolean(session.residentManagement)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const child = Boolean(session.parentSessionId || session.delegationDepth)
  const canProvision = !child && session.projectId && session.workspaceId && !session.worktree

  async function confirm() {
    if (busy || changed) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(session.id, enabled)
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title={enabled ? '允许这条对话管理分身？' : '撤销分身管理权限？'}
      description={enabled
        ? `「${session.title}」将能查看你${session.projectId ? '在本项目的' : '的个人'}分身列表，并自行完成以下操作。`
        : `「${session.title}」将不能再自行管理分身。已有分身和对话都会保留。`}
      variant={enabled ? 'primary' : 'danger'}
      confirmLabel={enabled ? '允许' : '撤销权限'}
      busy={busy}
      disabled={changed}
      error={changed ? '这条对话的绑定或权限已变化，请关闭后重新查看。' : error}
      onConfirm={confirm}
      onCancel={onClose}
    >
      {enabled && (
        <>
          <ul>
            {child && <li>子会话只能将自己设为分身，不能另建分身或绑定其他会话。</li>}
            {!child && !session.residentAgentId && <li>将自己设为分身。</li>}
            {!child && <li>将自己直接派发的{session.projectId ? '同项目' : '个人'}普通子会话设为分身。</li>}
            {canProvision && <li>未执行 Case 任务时，在当前已就绪的工作区创建或打开受限的专家分身。</li>}
          </ul>
          <p>
            授权仅对这条对话生效。子会话和交接后的新对话都不会继承。
            {!session.residentAgentId && '这条对话设为分身后，授权自动撤销。'}
          </p>
        </>
      )}
    </ConfirmDialog>
  )
}
