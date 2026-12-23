import { Share2 } from 'lucide-react'
import { Button } from './ui'
import './session-sharing.css'

type Props = {
  subject: '会话' | '预览'
  shared: boolean
  onClick: () => void
}

export function ShareButton({ subject, shared, onClick }: Props) {
  const label = '分享' + subject
  return <Button
    variant="quiet"
    size="sm"
    className={shared ? 'conversation-share-btn is-shared' : 'conversation-share-btn'}
    aria-label={label}
    aria-haspopup="dialog"
    title={shared ? '管理' + subject + '分享（已分享）' : label}
    onClick={onClick}
  >
    <Share2 size={14} />
    <span>分享</span>
    {shared && <span className="conversation-share-dot" aria-hidden="true" />}
  </Button>
}
