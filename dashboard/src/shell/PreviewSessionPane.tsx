import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, MessageSquare, PanelLeftOpen, RefreshCw, SquarePen } from 'lucide-react'
import type { PlatformApi } from '@/api'
import type { ReviewActions } from '@/attachment-review'
import { AttachmentPane, AttachmentPreview, deliveredPreview, type AttachmentPreviewProps } from '@/conversation-attachments'
import { LiveWebPreview } from '@/live-web-preview'
import { useCanPreviewPersonal, usePersonalPlugins } from '@/personal-plugin-context'
import type { PreviewSession } from '@/preview-session-contract'
import type { MessageAttachment, Session } from '@/types'
import { ActionMenu, Button, Notice } from '@/ui'
import type { ActionMenuItem } from '@/ui'
import { errorMessage } from '@/use-platform'
import type { PreviewSessionResource } from '@/workspace-state'
import { AuthorizedAttachment, ScreenshotPane } from './SessionAttachmentPane'
import './WebsitePane.css'

export type PreviewSessionBinding = {
  boundSession?: Session
  siblingSessions: readonly Session[]
  candidateSessions: readonly Session[]
  onSelectSession: (sessionId: string) => void
  onSplitWithSession: (sessionId?: string) => void
  onSplitNewSession: () => void
}

type Props = Pick<AttachmentPreviewProps, 'viewId' | 'onViewChange' | 'onOpenView'> & {
  api: PlatformApi
  resource: PreviewSessionResource
  previewSession?: PreviewSession
  previewSessionsLoaded?: boolean
  canEdit?: boolean
  active: boolean
  review?: ReviewActions
  sessionBinding?: PreviewSessionBinding
  onUpdateUrl?: (nextUrl: string) => Promise<void> | void
  onSyncWorkspaceFile?: () => Promise<PreviewSession>
  actions?: ReactNode
  leadingAction?: ReactNode
}

function buildTargetBar(
  sessionBinding: PreviewSessionBinding | undefined,
  extraButton?: ReactNode,
): ReactNode {
  if (!sessionBinding && !extraButton) return undefined
  const boundSession = sessionBinding?.boundSession
  const isBoundInCurrentSplit = Boolean(
    boundSession && sessionBinding?.siblingSessions.some((item) => item.id === boundSession.id),
  )

  const menuItems: ActionMenuItem[] = sessionBinding
    ? [
        {
          id: 'split-new',
          label: '在左侧分屏新建对话',
          icon: <SquarePen size={13} />,
          onSelect: () => sessionBinding.onSplitNewSession(),
        },
        ...(boundSession && !isBoundInCurrentSplit
          ? [{
              id: 'split-bound',
              label: `将「${boundSession.title}」分屏到左侧`,
              icon: <PanelLeftOpen size={13} />,
              onSelect: () => sessionBinding.onSplitWithSession(boundSession.id),
            }]
          : []),
        ...sessionBinding.candidateSessions.map((candidate, index) => {
          const isSibling = sessionBinding.siblingSessions.some((item) => item.id === candidate.id)
          const isCurrent = boundSession?.id === candidate.id
          return {
            id: `bind-${candidate.id}`,
            dividerBefore: index === 0,
            label: `${isSibling ? '同屏 · ' : ''}${candidate.title}`,
            icon: isCurrent ? <Check size={13} /> : <MessageSquare size={13} />,
            onSelect: () => sessionBinding.onSelectSession(candidate.id),
          }
        }),
      ]
    : []

  return (
    <div className="website-target-bar">
      {extraButton}
      {sessionBinding && !isBoundInCurrentSplit ? (
        <Button
          size="sm"
          variant="quiet"
          className="website-split-chat-btn"
          title={boundSession ? `在左侧分屏打开「${boundSession.title}」边聊边改` : '在左侧分屏打开对话，边勾选标注边迭代'}
          aria-label="分屏对话"
          onClick={() => {
            if (boundSession) sessionBinding.onSplitWithSession(boundSession.id)
            else if (sessionBinding.candidateSessions.length > 0) sessionBinding.onSplitWithSession(sessionBinding.candidateSessions[0].id)
            else sessionBinding.onSplitNewSession()
          }}
        >
          <PanelLeftOpen size={14} aria-hidden />
          <span>分屏对话</span>
        </Button>
      ) : null}
      {sessionBinding ? (
        <div className="website-target-trigger">
          <ActionMenu
            label={boundSession ? `标注目标对话：${boundSession.title}` : '选择标注目标对话'}
            title={boundSession ? `当前标注将发送到「${boundSession.title}」，点击切换` : '选择接收标注与引用的对话'}
            icon={
              <>
                <MessageSquare size={13} aria-hidden />
                <span className="website-target-label">
                  {boundSession ? boundSession.title : '选择标注对话'}
                </span>
                <ChevronDown size={12} aria-hidden />
              </>
            }
            items={menuItems}
          />
        </div>
      ) : null}
    </div>
  )
}

export function PreviewSessionPane({
  api,
  resource,
  previewSession,
  previewSessionsLoaded = true,
  canEdit = false,
  active,
  review,
  sessionBinding,
  onUpdateUrl,
  onSyncWorkspaceFile,
  viewId,
  onViewChange,
  onOpenView,
  actions,
  leadingAction,
}: Props) {
  const canPreviewPersonal = useCanPreviewPersonal()
  const personal = usePersonalPlugins()
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)
  const autoSyncedIdRef = useRef<string | null>(null)

  const triggerSync = useCallback(async () => {
    if (!onSyncWorkspaceFile || syncing) return
    setSyncing(true)
    setSyncError(null)
    try {
      await onSyncWorkspaceFile()
    } catch (caught) {
      setSyncError(errorMessage(caught))
    } finally {
      setSyncing(false)
    }
  }, [onSyncWorkspaceFile, syncing])

  useEffect(() => {
    if (
      !active ||
      !previewSession ||
      previewSession.sourceKind !== 'workspace_file' ||
      previewSession.assetId ||
      !onSyncWorkspaceFile ||
      autoSyncedIdRef.current === previewSession.id
    ) {
      return
    }
    autoSyncedIdRef.current = previewSession.id
    void triggerSync()
  }, [active, onSyncWorkspaceFile, previewSession, triggerSync])

  if (!active) return null

  if (!previewSession) {
    return (
      <AttachmentPane title="预览会话" actions={actions} leadingAction={leadingAction}>
        <div className="attachment-preview-state">
          {previewSessionsLoaded ? <Notice>该 Preview Session 已被移除或你已无权访问。</Notice> : <span role="status">正在加载 Preview Session…</span>}
        </div>
      </AttachmentPane>
    )
  }

  const boundSession = sessionBinding?.boundSession
  const sessionId = boundSession && review ? boundSession.id : ''
  const projectId = (boundSession ? boundSession.projectId : previewSession.projectId) || undefined

  if (previewSession.sourceKind === 'url') {
    const headerExtra = buildTargetBar(sessionBinding)
    return (
      <ScreenshotPane api={api} sessionId={sessionId} review={review} actions={actions} leadingAction={leadingAction}>
        {(capture, saved, open) => (
          <LiveWebPreview
            url={previewSession.url ?? ''}
            pageKey={resource.pageId}
            title={previewSession.title}
            persisted
            headerExtra={headerExtra}
            onRequireSession={sessionBinding ? () => {
              if (sessionBinding.candidateSessions.length > 0) sessionBinding.onSplitWithSession(sessionBinding.candidateSessions[0].id)
              else sessionBinding.onSplitNewSession()
            } : undefined}
            onSaveUrl={canEdit ? onUpdateUrl : undefined}
            target={{ api, sessionId, projectId, onReady: open }}
            onCapture={sessionId ? capture : undefined}
            actions={!saved && actions}
            leadingAction={!saved && leadingAction}
          />
        )}
      </ScreenshotPane>
    )
  }

  const syncButton = previewSession.sourceKind === 'workspace_file' && onSyncWorkspaceFile ? (
    <Button
      size="sm"
      variant="quiet"
      title={previewSession.workspacePath ? `从设备同步最新文件：${previewSession.workspacePath}` : '从设备同步最新文件'}
      aria-label="同步工作区文件"
      disabled={syncing}
      onClick={() => void triggerSync()}
    >
      <RefreshCw size={13} aria-hidden className={syncing ? 'animate-spin' : undefined} />
    </Button>
  ) : null

  const targetBar = buildTargetBar(sessionBinding, syncButton)
  const combinedActions = targetBar ? <>{targetBar}{actions}</> : actions

  if (!previewSession.assetId) {
    return (
      <AttachmentPane title={previewSession.title} actions={combinedActions} leadingAction={leadingAction}>
        <div className="attachment-preview-state">
          {syncing ? (
            <span role="status">正在从设备工作区读取文件…</span>
          ) : (
            <>
              {syncError ? <Notice tone="error">{syncError}</Notice> : <Notice>目标设备暂未同步该工作区文件，设备在线后可立即拉取预览。</Notice>}
              {onSyncWorkspaceFile ? (
                <Button size="sm" onClick={() => void triggerSync()}>从设备同步文件</Button>
              ) : null}
            </>
          )}
        </div>
      </AttachmentPane>
    )
  }

  const effectiveViewId = (viewId ?? (previewSession.pluginId?.startsWith('personal:') ? previewSession.pluginId : undefined)) as AttachmentPreviewProps['viewId']
  const syncErrorBanner = syncError ? <Notice tone="error">{syncError}</Notice> : null

  if (sessionId && review) {
    return (
      <>
        {syncErrorBanner}
        <AuthorizedAttachment
          key={`${sessionId}:${previewSession.assetId}`}
          api={api}
          sessionId={sessionId}
          assetId={previewSession.assetId}
          sessionLastSequence={boundSession?.lastSequence}
          active
          available
          review={review}
          viewId={effectiveViewId}
          onViewChange={onViewChange}
          onOpenView={onOpenView}
          actions={combinedActions}
          leadingAction={leadingAction}
        />
      </>
    )
  }

  const standaloneFile: MessageAttachment = {
    assetId: previewSession.assetId,
    name: previewSession.assetName || previewSession.workspacePath?.split('/').pop() || previewSession.title,
    mediaType: previewSession.assetMediaType || 'application/octet-stream',
    size: previewSession.assetSize ?? 0,
    previewable: Boolean(previewSession.assetPreviewable),
  }
  const versionParam = `&v=${encodeURIComponent(previewSession.assetId)}`
  const resolveStandaloneUrl = (_id: string, inline: boolean) =>
    `${api.origin}/api/v1/preview-sessions/${encodeURIComponent(previewSession.id)}/content${inline ? `?preview=1${versionParam}` : `?download=1${versionParam}`}`

  if (deliveredPreview(standaloneFile) || canPreviewPersonal(standaloneFile)) {
    return (
      <>
        {syncErrorBanner}
        <AttachmentPreview
          key={previewSession.assetId}
          attachment={standaloneFile}
          resolveUrl={resolveStandaloneUrl}
          viewId={effectiveViewId}
          onViewChange={onViewChange}
          onOpenView={onOpenView}
          actions={combinedActions}
          leadingAction={leadingAction}
        />
      </>
    )
  }

  return (
    <AttachmentPane title={previewSession.title} actions={combinedActions} leadingAction={leadingAction}>
      <div className="attachment-preview-state">
        {personal?.loading ? '正在检查可用的预览插件…' : '此文件暂不支持在线预览，或分屏绑定对话后直接发送给 Agent。'}
        <a className="button button-default button-sm" href={resolveStandaloneUrl(previewSession.assetId, false)} download={standaloneFile.name}>下载文件</a>
      </div>
    </AttachmentPane>
  )
}
