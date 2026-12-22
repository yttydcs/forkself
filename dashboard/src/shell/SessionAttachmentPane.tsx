import { useEffect, useState, type ReactNode } from 'react'
import { sessionAttachmentUrl, type PlatformApi } from '@/api'
import { AttachmentPane, AttachmentPreview, deliveredPreview } from '@/conversation-attachments'
import type { MessageAttachment } from '@/types'
import { Button, Notice } from '@/ui'
import { errorMessage } from '@/use-platform'

type Props = {
  api: PlatformApi
  sessionId: string
  assetId: string
  active: boolean
  available: boolean
  viewToken?: string
  actions?: ReactNode
  leadingAction?: ReactNode
}

// A restored layout contains IDs only. Never open a share just to render a
// background pane or keep its previous content after access is withdrawn.
export function SessionAttachmentPane(props: Props) {
  if (!props.active) return null
  if (!props.available) {
    return (
      <AttachmentPane title="文件预览" actions={props.actions} leadingAction={props.leadingAction}>
        <div className="attachment-preview-state">请先打开有权访问此附件的会话。</div>
      </AttachmentPane>
    )
  }
  return <AuthorizedAttachment {...props} />
}

function AuthorizedAttachment({ api, assetId, sessionId, viewToken, actions, leadingAction }: Props) {
  const [result, setResult] = useState<{ file: MessageAttachment } | { error: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    api.getSessionAttachment(sessionId, assetId, signal).then(
      file => { if (!signal.aborted) setResult({ file }) },
      error => { if (!signal.aborted) setResult({ error: errorMessage(error) }) },
    )
    return () => controller.abort()
  }, [api, sessionId, assetId, viewToken, attempt])

  const resolveUrl = (id: string, preview: boolean) => sessionAttachmentUrl(api.origin, sessionId, id, preview, viewToken)
  if (result && 'file' in result) {
    const { file } = result
    if (deliveredPreview(file)) {
      return <AttachmentPreview attachment={file} resolveUrl={resolveUrl} actions={actions} leadingAction={leadingAction}
        previewImage={!viewToken && file.markdown?.sourceEventId
          ? (source, name, signal) => api.previewSessionImage(sessionId, source, name, assetId, signal) : undefined} />
    }
    return (
      <AttachmentPane title={file.name || '文件预览'} actions={actions} leadingAction={leadingAction}>
        <div className="attachment-preview-state">
          此文件不支持在线预览。
          <a className="button button-default button-sm" href={resolveUrl(assetId, false)} download={file.name}>下载文件</a>
        </div>
      </AttachmentPane>
    )
  }
  return (
    <AttachmentPane title="文件预览" actions={actions} leadingAction={leadingAction}>
      <div className="attachment-preview-state">
        {result ? <>
          <Notice tone="error">{result.error}</Notice>
          <Button size="sm" onClick={() => { setResult(undefined); setAttempt(value => value + 1) }}>重试</Button>
        </> : <span role="status">正在加载…</span>}
      </div>
    </AttachmentPane>
  )
}