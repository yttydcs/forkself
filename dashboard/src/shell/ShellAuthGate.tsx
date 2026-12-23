import { memo } from 'react'
import { UIButton } from '@/components/ui'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import type { AuthStatus, InvitationPreview, User } from '@/types'
import { AuthEntryPage } from '@/auth-page'
import {
  EmailActionRouteView,
  PublicSessionShareRouteView,
  PublicTableShareRouteView,
} from '@/app-public-routes'
import type { PrimarySection } from '@/primary-navigation'
import type { TableFocusTarget } from '@/memory-workspace'
import { findSessionView, focusView, openResource } from '@/workspace-state'
import type { WorkspaceState } from '@/workspace-state'
import { writePendingEmailActionToken } from './types'
import type { AuthPhase } from './types'

export type ShellPublicAndAuthRoutesProps = {
  api: PlatformApi
  activeUser: User | null
  authPhase: AuthPhase
  authStatus: AuthStatus | null
  authStatusError: string | null
  pendingInviteToken: string | null
  setPendingInviteToken: Dispatch<SetStateAction<string | null>>
  emailActionToken: string | null
  setEmailActionToken: Dispatch<SetStateAction<string | null>>
  emailActionAwaitingLogin: boolean
  setEmailActionAwaitingLogin: Dispatch<SetStateAction<boolean>>
  publicTableShareToken: string | null
  setPublicTableShareToken: Dispatch<SetStateAction<string | null>>
  publicShareToken: string | null
  setPublicShareToken: Dispatch<SetStateAction<string | null>>
  setAuthCheckRevision: Dispatch<SetStateAction<number>>
  setVisitedSections: Dispatch<SetStateAction<ReadonlySet<PrimarySection>>>
  setSection: Dispatch<SetStateAction<PrimarySection>>
  setTableFocusTarget: Dispatch<SetStateAction<TableFocusTarget | null>>
  workspaceRef: MutableRefObject<WorkspaceState>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  previewInvite: (token: string) => Promise<InvitationPreview>
  resetScopedState: () => void
  setApi: Dispatch<SetStateAction<PlatformApi>>
  setAuthPhase: Dispatch<SetStateAction<AuthPhase>>
}

export const ShellPublicAndAuthRoutes = memo(function ShellPublicAndAuthRoutes({
  api,
  activeUser,
  authPhase,
  authStatus,
  authStatusError,
  pendingInviteToken,
  setPendingInviteToken,
  emailActionToken,
  setEmailActionToken,
  emailActionAwaitingLogin,
  setEmailActionAwaitingLogin,
  publicTableShareToken,
  setPublicTableShareToken,
  publicShareToken,
  setPublicShareToken,
  setAuthCheckRevision,
  setVisitedSections,
  setSection,
  setTableFocusTarget,
  workspaceRef,
  setWorkspace,
  previewInvite,
  resetScopedState,
  setApi,
  setAuthPhase,
}: ShellPublicAndAuthRoutesProps) {
  if (emailActionToken && !emailActionAwaitingLogin) {
    return (
      <EmailActionRouteView
        api={api}
        token={emailActionToken}
        activeUser={activeUser ?? undefined}
        authChecking={authPhase === 'checking'}
        onRequireLogin={() => {
          writePendingEmailActionToken(emailActionToken)
          try {
            const url = new URL(window.location.href)
            if (!url.pathname.startsWith('/email-action/')) {
              url.searchParams.set('emailActionToken', emailActionToken)
              window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
            }
          } catch {
            // Ignore URL history errors.
          }
          setEmailActionAwaitingLogin(true)
        }}
        onEnterWorkspace={() => {
          writePendingEmailActionToken(null)
          const url = new URL(window.location.href)
          if (url.pathname.startsWith('/email-action/')) url.pathname = '/'
          url.searchParams.delete('emailActionToken')
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
          setEmailActionAwaitingLogin(false)
          setEmailActionToken(null)
        }}
      />
    )
  }

  if (publicTableShareToken) {
    return (
      <PublicTableShareRouteView
        api={api}
        shareToken={publicTableShareToken}
        activeUser={activeUser ?? undefined}
        onEnterWorkspace={(targetTableId) => {
          const url = new URL(window.location.href)
          url.searchParams.delete('tableShare')
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
          setPublicTableShareToken(null)
          if (targetTableId && activeUser) {
            setVisitedSections((current) => (current.has('information') ? current : new Set([...current, 'information'])))
            setSection('information')
            setTableFocusTarget({ nonce: Date.now(), tableId: targetTableId })
          }
        }}
      />
    )
  }

  if (publicShareToken) {
    return (
      <PublicSessionShareRouteView
        api={api}
        shareToken={publicShareToken}
        activeUser={activeUser ?? undefined}
        onEnterWorkspace={(targetSessionId) => {
          const url = new URL(window.location.href)
          url.searchParams.delete('share')
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
          setPublicShareToken(null)
          if (targetSessionId && activeUser) {
            const existing = findSessionView(workspaceRef.current, targetSessionId)
            if (existing) setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
            else setWorkspace((current) => openResource(current, { kind: 'session', sessionId: targetSessionId }, 'focused'))
            setSection('workspace')
          }
        }}
      />
    )
  }

  if (authPhase === 'checking') {
    if (authStatusError) {
      return (
        <main className="auth-shell account-verification" aria-label="正在重新连接">
          <section className="auth-card">
            <h1>正在重新连接</h1>
            <p role="status">暂时无法检查登录状态，连接恢复后会自动重试。</p>
            <div className="account-verification-actions">
              <UIButton variant="outline" onClick={() => setAuthCheckRevision(n => n + 1)}>重新检查服务</UIButton>
            </div>
          </section>
        </main>
      )
    }
    return (
      <main className="auth-shell" aria-label="正在验证会话">
        <div className="auth-checking">正在检查登录状态…</div>
      </main>
    )
  }

  return (
    <AuthEntryPage
      authStatus={authStatus}
      statusLoading={false}
      statusError={authStatusError}
      initialInviteToken={pendingInviteToken}
      onRetryStatus={() => setAuthCheckRevision((n) => n + 1)}
      onLogin={async (email, password, rememberMe) => {
        await api.login(email, password, rememberMe)
        setPendingInviteToken(null)
      }}
      onBootstrap={async (input, ownerProof) => {
        await api.bootstrap(input, ownerProof)
        setPendingInviteToken(null)
      }}
      onRegister={async (input) => {
        await api.register(input)
        setPendingInviteToken(null)
      }}
      onPreviewInvite={previewInvite}
      onLegacyConnect={async (legacyApi) => {
        resetScopedState()
        setApi(legacyApi)
        setAuthPhase('authenticated')
      }}
    />
  )
})
