import type { PlatformApi } from './api'
import { LazyBoundary, lazyRetryable } from './lazy-boundary'
import type { User } from './types'

const PublicShareView = lazyRetryable(() => import('./public-share-view').then((m) => ({ default: m.PublicShareView })))
const PublicTableShareView = lazyRetryable(() => import('./public-table-share-view').then((m) => ({ default: m.PublicTableShareView })))
const EmailActionConfirmView = lazyRetryable(() => import('./email-action-confirm-view').then((m) => ({ default: m.EmailActionConfirmView })))

export function ModuleLoadingFallback() {
  return (
    <div className="flex h-full min-h-[240px] w-full items-center justify-center text-sm text-muted-foreground" role="status" aria-live="polite">
      正在加载模块…
    </div>
  )
}

export function EmailActionRouteView({
  api,
  token,
  activeUser,
  authChecking,
  onRequireLogin,
  onEnterWorkspace,
}: {
  api: PlatformApi
  token: string
  activeUser?: User
  authChecking: boolean
  onRequireLogin: () => void
  onEnterWorkspace: () => void
}) {
  return (
    <LazyBoundary fallback={<ModuleLoadingFallback />}>
      <EmailActionConfirmView
        key={`${token}:${activeUser?.id ?? 'anon'}`}
        api={api}
        token={token}
        currentUser={activeUser}
        authChecking={authChecking}
        onRequireLogin={onRequireLogin}
        onEnterWorkspace={onEnterWorkspace}
      />
    </LazyBoundary>
  )
}

export function PublicTableShareRouteView({
  api,
  shareToken,
  activeUser,
  onEnterWorkspace,
}: {
  api: PlatformApi
  shareToken: string
  activeUser?: User
  onEnterWorkspace: (targetTableId?: string) => void
}) {
  return (
    <LazyBoundary fallback={<ModuleLoadingFallback />}>
      <PublicTableShareView
        api={api}
        shareToken={shareToken}
        currentUser={activeUser}
        onEnterWorkspace={onEnterWorkspace}
      />
    </LazyBoundary>
  )
}

export function PublicSessionShareRouteView({
  api,
  shareToken,
  activeUser,
  onEnterWorkspace,
}: {
  api: PlatformApi
  shareToken: string
  activeUser?: User
  onEnterWorkspace: (targetSessionId?: string) => void
}) {
  return (
    <LazyBoundary fallback={<ModuleLoadingFallback />}>
      <PublicShareView
        api={api}
        shareToken={shareToken}
        currentUser={activeUser}
        onEnterWorkspace={onEnterWorkspace}
      />
    </LazyBoundary>
  )
}
