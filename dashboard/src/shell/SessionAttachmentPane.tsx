import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { previewCandidates } from '@/preview-views'
import { PreviewCaptureScope } from '@/preview-capture-scope'
import { regionCapture } from '@/web-capture'
import type { SaveWebStill } from '@/use-web-still'
import './WebsitePane.css'
import { ApiError, sessionAttachmentUrl, type PlatformApi } from '@/api'
import { ReviewableAttachment, type ReviewActions } from '@/attachment-review'
import type { ReviewData } from '@/attachment-review-contract'
import { AttachmentPane, AttachmentPreview, deliveredPreview, type AttachmentPreviewProps } from '@/conversation-attachments'
import type { MessageAttachment } from '@/types'
import { Button, Notice } from '@/ui'
import { errorMessage } from '@/use-platform'
import { useCanPreviewPersonal, usePersonalPlugins } from '@/personal-plugin-context'

type Props = Pick<AttachmentPreviewProps, 'viewId' | 'onViewChange' | 'onOpenView'> & {
  api: PlatformApi
  sessionId: string
  assetId: string
  active: boolean
  available: boolean
  viewToken?: string
  sessionLastSequence?: number
  review?: ReviewActions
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

type ScreenshotProps = Pick<Props, 'api' | 'sessionId' | 'actions' | 'leadingAction'> & {
  review?: ReviewActions
  children: (capture: SaveWebStill, showImage: boolean, open: (file: MessageAttachment) => void) => ReactNode
}

// Keep the original page mounted while the saved image is being reviewed. The
// element index belongs to this capture only and must never enter layout sync.
export function ScreenshotPane({ api, sessionId, review, actions, leadingAction, children }: ScreenshotProps) {
  const [image, setImage] = useState<{ sessionId: string; assetId: string; initialAnnotation?: ReviewActions['initialAnnotation'] }>()
  const activeImage = image && review && sessionId && image.sessionId === sessionId ? image : undefined
  const capture: SaveWebStill = (file, region, elements) => {
    if (sessionId) setImage({ sessionId, assetId: file.assetId, initialAnnotation: { region, elements } })
  }
  const open = (file: MessageAttachment) => {
    if (sessionId) setImage({ sessionId, assetId: file.assetId })
  }
  return <>
    <div className="website-pane-live" inert={!!activeImage} aria-hidden={!!activeImage}>
      {children(capture, !!activeImage, open)}
    </div>
    {activeImage && review && <AuthorizedAttachment key={`${activeImage.sessionId}:${activeImage.assetId}`} api={api} sessionId={sessionId} assetId={activeImage.assetId}
      active available review={{ ...review, initialAnnotation: activeImage.initialAnnotation, onSnapshot: undefined }}
      leadingAction={leadingAction} actions={<>
        <Button size="sm" variant="quiet" onClick={() => setImage(undefined)}>
          <ArrowLeft size={14} aria-hidden />返回网页
        </Button>
        {actions}
      </>} />}
  </>
}

export function AuthorizedAttachment({ api, assetId, sessionId, viewToken, sessionLastSequence, review, actions, leadingAction, viewId, onViewChange, onOpenView }: Props) {
  const owner = !!review && !viewToken && !api.hasLegacyCredential
  const canPreview = useCanPreviewPersonal()
  const personal = usePersonalPlugins()
  const [result, setResult] = useState<{ file: MessageAttachment; snapshot?: ReviewData } | { error: string }>()
  const [sharedInSession, setSharedInSession] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const initialSeqRef = useRef(sessionLastSequence)
  useEffect(() => {
    initialSeqRef.current = sessionLastSequence
    setSharedInSession(false)
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        return { file: await api.getSessionAttachment(sessionId, assetId, signal) }
      } catch (err) {
        // A captured screenshot or Preview Session belongs to the session before it appears in chat.
        if (signal.aborted || !owner || !(err instanceof ApiError) || err.status !== 404) throw err
        const snapshot = await api.getAttachmentReview({ sessionId, assetId }, signal)
        return { file: snapshot.file, snapshot }
      }
    }
    load().then(
      file => { if (!signal.aborted) setResult(file) },
      error => { if (!signal.aborted) setResult({ error: errorMessage(error) }) },
    )
    return () => controller.abort()
  }, [api, sessionId, assetId, viewToken, owner, attempt])

  const needsShareRecheck = Boolean(result && 'file' in result && result.snapshot && !sharedInSession && owner)
  useEffect(() => {
    if (!needsShareRecheck || sessionLastSequence === undefined) return
    if (initialSeqRef.current !== undefined && sessionLastSequence <= initialSeqRef.current) return
    initialSeqRef.current = sessionLastSequence
    const controller = new AbortController()
    api.getSessionAttachment(sessionId, assetId, controller.signal).then(
      () => { if (!controller.signal.aborted) setSharedInSession(true) },
      () => { /* Still unshared in this session; keep includeOriginal active. */ },
    )
    return () => controller.abort()
  }, [api, assetId, needsShareRecheck, sessionId, sessionLastSequence])

  const resolveUrl = (id: string, preview: boolean) => sessionAttachmentUrl(api.origin, sessionId, id, preview, viewToken)
  if (result && 'file' in result) {
    const { file, snapshot } = result
    const includeOriginal = Boolean(snapshot) && !sharedInSession
    const effectiveUrl = snapshot
      ? (id: string, inline: boolean) => resolveUrl(id, false) + '/review/content' + (inline ? '?preview=1' : '?download=1')
      : resolveUrl
    const builtin = deliveredPreview(file)
    if (builtin || canPreview(file)) {
      const preview = {
        attachment: file, resolveUrl: effectiveUrl, actions, leadingAction, viewId, onViewChange, onOpenView,
        previewImage: !viewToken && file.markdown?.sourceEventId
          ? (source: string, name: string, signal: AbortSignal) => api.previewSessionImage(sessionId, source, name, assetId, signal) : undefined,
      }
      if (!owner) return <AttachmentPreview {...preview} />
      if (review?.onSnapshot && previewCandidates(file).plugins.some(plugin => plugin.capture) && regionCapture()) {
        return <ScreenshotPane api={api} sessionId={sessionId} review={review} actions={actions} leadingAction={leadingAction}>
          {(capture, saved, open) => (
            <PreviewCaptureScope target={{ api, sessionId, projectId: review.projectId, onReady: open }}
              onCapture={capture} actions={actions} leadingAction={leadingAction}>
              <ReviewableAttachment {...preview} {...review} api={api} target={{ sessionId, assetId }}
                snapshot={snapshot} includeOriginal={includeOriginal}
                actions={!saved && actions} leadingAction={!saved && leadingAction} />
            </PreviewCaptureScope>
          )}
        </ScreenshotPane>
      }
      return <ReviewableAttachment {...preview} {...review} api={api} target={{ sessionId, assetId }}
        snapshot={snapshot} includeOriginal={includeOriginal} />
    }
    return (
      <AttachmentPane title={file.name || '文件预览'} actions={actions} leadingAction={leadingAction}>
        <div className="attachment-preview-state">
          {personal?.loading ? '正在检查可用的预览插件…' : viewId?.startsWith('personal:')
            ? '原预览插件已停用、卸载或更新。' : '此文件不支持在线预览。'}
          <a className="button button-default button-sm" href={effectiveUrl(assetId, false)} download={file.name}>下载文件</a>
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
