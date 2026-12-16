import { memo } from 'react'
import { AppWindow, LayoutDashboard } from 'lucide-react'
import type { PlatformApi } from '@/api'
import type { Session } from '@/types'
import { Button, Notice } from '@/ui'
import type { ParsedPopoutLaunch } from '@/workspace-window-sync'
import type { ModalView, SharedOpenStatus } from './types'
import { SessionViewPane } from './SessionViewPane'
import type { SessionViewPaneProps } from './SessionViewPane'

export type PopoutSessionViewProps = {
  api: PlatformApi
  popoutHighlight: boolean
  popoutLaunch: ParsedPopoutLaunch
  popoutSessionId: string | null
  sessionsLoaded: boolean
  authorizedPopoutSession: Session | null
  sharedOpenState: Record<string, SharedOpenStatus>
  view: ModalView
  popoutClosePrompt: boolean
  hasMemorySaveTarget: boolean
  onExitPopoutToWorkspace: (sessionId?: string) => void
  onMarkReadThrough: (sessionId: string, sequence: number) => void
  sessionViewSharedProps: Omit<SessionViewPaneProps, 'session' | 'paneId' | 'actions' | 'dragHandle' | 'allowPopout' | 'onReadThrough'>
}

export const PopoutSessionView = memo(function PopoutSessionView({
  api,
  popoutHighlight,
  popoutLaunch,
  popoutSessionId,
  sessionsLoaded,
  authorizedPopoutSession,
  sharedOpenState,
  view,
  popoutClosePrompt,
  hasMemorySaveTarget,
  onExitPopoutToWorkspace,
  onMarkReadThrough,
  sessionViewSharedProps,
}: PopoutSessionViewProps) {
  return (
    <main className={`popout-shell${popoutHighlight ? ' is-highlighted' : ''}`} aria-label="独立会话视图">
      <header className="popout-toolbar">
        <span className="popout-badge">
          <AppWindow size={14} aria-hidden="true" />独立会话视图
        </span>
        <div className="popout-toolbar-actions">
          <Button variant="quiet" size="sm" onClick={() => onExitPopoutToWorkspace(authorizedPopoutSession?.id)}>
            <LayoutDashboard size={14} />切换为完整工作台
          </Button>
        </div>
      </header>
      {popoutLaunch.mode === 'invalid' ? (
        <div className="pane-unavailable">
          <Notice>独立会话视图链接无效，未指定合法的会话标识。</Notice>
          <Button variant="primary" onClick={() => onExitPopoutToWorkspace()}>进入完整工作台</Button>
        </div>
      ) : api.hasLegacyCredential || !api.currentUser ? (
        <div className="pane-unavailable">
          <Notice>独立会话视图需要使用本地账户登录验证。</Notice>
          <Button variant="primary" onClick={() => onExitPopoutToWorkspace()}>进入完整工作台</Button>
        </div>
      ) : !sessionsLoaded ? (
        <div className="auth-checking" role="status">正在验证会话访问权限…</div>
      ) : !authorizedPopoutSession ? (
        <div className="pane-unavailable">
          {(() => {
            const shareState = popoutSessionId ? sharedOpenState[popoutSessionId] : undefined
            const shareErr = shareState && typeof shareState === 'object' && 'error' in shareState ? shareState.error : null
            return <Notice tone={shareErr ? 'error' : 'warning'}>{shareErr ?? '无法打开此会话视图：目标会话不存在或当前账户无权访问。'}</Notice>
          })()}
          <Button variant="primary" onClick={() => onExitPopoutToWorkspace()}>进入完整工作台</Button>
        </div>
      ) : (
        <SessionViewPane
          {...sessionViewSharedProps}
          session={authorizedPopoutSession}
          onReadThrough={
            !view && !popoutClosePrompt && !hasMemorySaveTarget
              ? (sequence) => onMarkReadThrough(authorizedPopoutSession.id, sequence)
              : undefined
          }
          allowPopout={false}
        />
      )}
    </main>
  )
})
