import type { ReactElement } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { SessionStatus } from './types'
import { statusNames, Tooltip } from './ui'
import './session-activity.css'

export function SessionActivity({ status, unread = false, tooltip = true, accountFailureHold, reserveSpace = false }: {
  status: SessionStatus
  unread?: boolean
  tooltip?: boolean
  accountFailureHold?: boolean
  reserveSpace?: boolean
}) {
  const wrap = (label: string, node: ReactElement<Record<string, unknown>>) => (tooltip ? <Tooltip content={label}>{node}</Tooltip> : node)
  const busy = status === 'opening' || status === 'running' || status === 'closing'
  if (busy) {
    return wrap(
      statusNames[status],
      <span className={`session-activity activity-${status}`} aria-hidden="true">
        <LoaderCircle size={12} className="session-working" />
      </span>,
    )
  }
  if (status === 'waiting_permission') {
    return wrap(
      statusNames.waiting_permission,
      <span className="session-activity activity-waiting_permission" aria-hidden="true">
        <i className="session-status-dot session-waiting-dot" />
      </span>,
    )
  }
  if (status === 'error' || status === 'disconnected') {
    return wrap(
      statusNames[status],
      <span className={`session-activity activity-${status}`} aria-hidden="true">
        <i className="session-status-dot session-error-dot" />
      </span>,
    )
  }
  if (accountFailureHold && status === 'idle') {
    return wrap('账号受限，排队消息已暂停', <span className="resident-alert-tag is-waiting">账号受限</span>)
  }
  if (!unread) return reserveSpace ? <span className="session-activity" aria-hidden="true" /> : null
  return wrap(
    '有未读结果',
    <span className="session-activity activity-unread" aria-hidden="true">
      <i className="session-unread-dot" />
    </span>,
  )
}
