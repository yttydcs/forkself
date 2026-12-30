import type { ReactNode } from 'react'
import type { PlatformApi } from '@/api'
import type { ReviewActions } from '@/attachment-review'
import { AttachmentPane } from '@/conversation-attachments'
import { LiveWebPreview } from '@/live-web-preview'
import { updateWebsiteAddress, websiteAddress, type WebsiteResource } from '@/workspace-state'
import { ScreenshotPane } from './SessionAttachmentPane'

type Props = {
  api: PlatformApi
  resource: WebsiteResource
  active: boolean
  review?: ReviewActions
  onSaveToSidebar?: (currentUrl: string) => Promise<void> | void
  actions?: ReactNode
  leadingAction?: ReactNode
}

export function WebsitePane({
  api,
  resource,
  active,
  review,
  onSaveToSidebar,
  actions,
  leadingAction,
}: Props) {
  if (!active) return null

  if (!review) {
    return (
      <AttachmentPane title="网页预览" actions={actions} leadingAction={leadingAction}>
        <div className="attachment-preview-state">请先打开自己有编辑权限的未归档会话。</div>
      </AttachmentPane>
    )
  }

  const { sessionId } = resource
  return (
    <ScreenshotPane api={api} sessionId={sessionId} review={review} actions={actions} leadingAction={leadingAction}>
      {(capture, saved, open) => (
        <LiveWebPreview
          url={websiteAddress(resource, api.identityKey)}
          pageKey={resource.pageId}
          target={{ api, sessionId, projectId: review.projectId, onReady: open }}
          onEntryChange={nextUrl => updateWebsiteAddress(resource, api.identityKey, nextUrl)}
          onSaveToSidebar={onSaveToSidebar}
          onCapture={capture}
          actions={!saved && actions}
          leadingAction={!saved && leadingAction}
        />
      )}
    </ScreenshotPane>
  )
}
