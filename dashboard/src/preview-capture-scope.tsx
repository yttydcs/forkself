import { useCallback, useRef, type ReactNode } from 'react'
import { Camera, Scan } from 'lucide-react'
import { AttachmentPane } from './conversation-attachments'
import { PreviewCaptureContext, type PreviewSurface } from './preview-capture-context'
import type { ReviewSnapshotTarget } from './review-snapshot'
import { Button, Notice } from './ui'
import { useWebStill, type SaveWebStill } from './use-web-still'
import { tabCapture } from './web-capture'

type Props = {
  target: ReviewSnapshotTarget
  onCapture: SaveWebStill
  children: ReactNode
  leadingAction?: ReactNode
  actions?: ReactNode
}

export function PreviewCaptureScope({ target, onCapture, children, leadingAction, actions }: Props) {
  const surface = useRef<PreviewSurface | null>(null)
  const registerCapture = useCallback((next: PreviewSurface | null) => { surface.current = next }, [])
  const { heading, tools, body, busy, error, capture, reset, dismissError, hasDraft, resume } = useWebStill(target, onCapture)

  function start() {
    const current = surface.current
    if (!current) return reset('请等预览加载完成后再定格。')
    void capture({
      ...tabCapture(current.element),
      readElements: current.readElements,
      isCurrent: () => current === surface.current && current.element.isConnected,
    })
  }

  const button = <Button variant="quiet" size="sm" className="icon-button" disabled={!!busy}
    aria-label={hasDraft ? '查看静态画面' : '标注当前画面'}
    title={hasDraft ? '继续标注已定格的画面' : '标注当前画面，授权时请选择当前工作台标签页'}
    onClick={hasDraft ? resume : start}>
    {hasDraft ? <Scan size={15} aria-hidden /> : <Camera size={15} aria-hidden />}
  </Button>
  return <>
    <div className="preview-capture-live" inert={!!body} aria-hidden={!!body}>
      <PreviewCaptureContext.Provider value={{ registerCapture, button, reading: busy === 'reading' }}>
        {children}
      </PreviewCaptureContext.Provider>
    </div>
    {heading && <AttachmentPane title={heading} leadingAction={leadingAction} actions={<>{tools}{actions}</>}>
      <div className="live-web-preview">{body}</div>
    </AttachmentPane>}
    {error && <div className="review-load-error">
      <Notice tone="error">{error}</Notice>
      <Button variant="quiet" size="sm" onClick={dismissError}>关闭</Button>
    </div>}
  </>
}
