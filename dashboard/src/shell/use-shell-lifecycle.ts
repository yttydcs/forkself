import { useCallback, useEffect, useMemo } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import type { AuthStatus, Case, ResidentAgent, Session, SessionEvent } from '@/types'
import type { PrimarySection } from '@/primary-navigation'
import type { ToastApi } from '@/toast'
import { errorMessage } from '@/use-platform'
import { activeWorkspace, openResource, panesOf } from '@/workspace-state'
import type { RemoteResource, WorkspaceState } from '@/workspace-state'
import { readPendingEmailActionToken } from './types'
import type { AuthPhase, ModalView, SharedOpenStatus } from './types'
import { useLiveSessionCasesSync } from './use-shell-auth-and-data'

export function useShellSessionSubscriptions({
  api,
  workspace,
  section,
  isPopoutMode,
  popoutSessionId,
  sharedOpenState,
  setSharedOpenState,
  setRetainedSharedSessions,
  openSessionIdSetRef,
}: {
  api: PlatformApi
  workspace: WorkspaceState
  section: PrimarySection
  isPopoutMode: boolean
  popoutSessionId: string | null
  sharedOpenState: Record<string, SharedOpenStatus>
  setSharedOpenState: Dispatch<SetStateAction<Record<string, SharedOpenStatus>>>
  setRetainedSharedSessions: Dispatch<SetStateAction<Record<string, Session>>>
  openSessionIdSetRef: MutableRefObject<ReadonlySet<string>>
}) {
  const active = activeWorkspace(workspace)
  const selected = panesOf(active.root).find((pane) => pane.id === active.focusedPaneId)?.resource
  const workspaceSelectedId = selected?.kind === 'session' ? selected.sessionId : null
  const effectiveSelectedSessionId = isPopoutMode ? popoutSessionId : workspaceSelectedId
  const openSessionIdSet = useMemo(() => {
    if (isPopoutMode) return new Set(popoutSessionId ? [popoutSessionId] : [])
    return new Set(workspace.tabs.flatMap((tab) =>
      panesOf(tab.root).flatMap((pane) => (pane.resource.kind === 'session' ? [pane.resource.sessionId] : [])),
    ))
  }, [isPopoutMode, popoutSessionId, workspace.tabs])
  openSessionIdSetRef.current = openSessionIdSet
  const readySharedSessionIds = useMemo(
    () => Object.entries(sharedOpenState).filter(([, state]) => state === 'ready').map(([id]) => id),
    [sharedOpenState],
  )
  const pollableSubscribedIds = useMemo(
    () => [...openSessionIdSet].filter((id) => {
      const state = sharedOpenState[id]
      return !(typeof state === 'object' && state !== null && 'error' in state)
    }),
    [openSessionIdSet, sharedOpenState],
  )
  const pollableSelectedSessionId = effectiveSelectedSessionId && pollableSubscribedIds.includes(effectiveSelectedSessionId)
    ? effectiveSelectedSessionId
    : null
  const foregroundSessionIds = useMemo(
    () => isPopoutMode
      ? popoutSessionId ? [popoutSessionId] : []
      : section === 'workspace'
        ? panesOf(active.root).flatMap((pane) => (pane.resource.kind === 'session' ? [pane.resource.sessionId] : []))
        : [],
    [isPopoutMode, popoutSessionId, section, active.root],
  )

  const handleShareExpired = useCallback(
    (sessionId: string) => {
      api.clearShareViewToken(sessionId)
      setRetainedSharedSessions((current) => {
        if (!(sessionId in current)) return current
        const next = { ...current }
        delete next[sessionId]
        return next
      })
      setSharedOpenState((current) => ({
        ...current,
        [sessionId]: { error: '无法打开共享会话：此分享已达最大阅读次数、已过期或已被撤销。' },
      }))
    },
    [api, setRetainedSharedSessions, setSharedOpenState],
  )

  return {
    active,
    selected,
    workspaceSelectedId,
    openSessionIdSet,
    readySharedSessionIds,
    pollableSubscribedIds,
    pollableSelectedSessionId,
    foregroundSessionIds,
    handleShareExpired,
  }
}

export type RemoteLaunchState = {
  resource?: RemoteResource
  invalid?: boolean
}

export type UseShellLifecycleParams = {
  api: PlatformApi
  authPhase: AuthPhase
  authCheckRevision: number
  identityKey: string
  accountLocked: boolean
  publicShareToken: string | null
  isPopoutMode: boolean
  activeTabId: string
  hasUnsavedWork: boolean
  remoteEnabled: boolean
  remoteLaunch: RemoteLaunchState
  setRemoteLaunch: Dispatch<SetStateAction<RemoteLaunchState>>
  unreadWarning: string | null
  emailActionAwaitingLogin: boolean
  emailActionToken: string | null
  setEmailActionToken: Dispatch<SetStateAction<string | null>>
  setEmailActionAwaitingLogin: Dispatch<SetStateAction<boolean>>
  setAuthPhase: Dispatch<SetStateAction<AuthPhase>>
  setAuthStatus: Dispatch<SetStateAction<AuthStatus | null>>
  setAuthStatusError: Dispatch<SetStateAction<string | null>>
  setIdentityKey: Dispatch<SetStateAction<string>>
  setView: Dispatch<SetStateAction<ModalView>>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  identityAbortRef: MutableRefObject<AbortController>
  explicitWindowCloseRef: MutableRefObject<boolean>
  resetScopedState: () => void
  resetDnd: () => void
  clearRemoteViews: () => void
  clearLaunchTimers: () => void
  foregroundSessionIds: readonly string[]
  platformSessions: readonly Session[]
  eventsBySession: Record<string, SessionEvent[]>
  residentAgents: readonly ResidentAgent[]
  sessionCasesBySession: Record<string, Case[]>
  lastResidentSyncSigRef: MutableRefObject<string>
  loadedSessionCaseIdsRef: MutableRefObject<Set<string>>
  seenSessionNoticeCaseKeysRef: MutableRefObject<Set<string>>
  lastSessionCaseFetchAtRef: MutableRefObject<Map<string, number>>
  refreshResidentAgents: (signal?: AbortSignal) => Promise<void>
  loadSessionCases: (sessionId: string) => void
  toast: ToastApi
}

export function useShellLifecycle({
  api,
  authPhase,
  authCheckRevision,
  identityKey,
  accountLocked,
  publicShareToken,
  isPopoutMode,
  activeTabId,
  hasUnsavedWork,
  remoteEnabled,
  remoteLaunch,
  setRemoteLaunch,
  unreadWarning,
  emailActionAwaitingLogin,
  emailActionToken,
  setEmailActionToken,
  setEmailActionAwaitingLogin,
  setAuthPhase,
  setAuthStatus,
  setAuthStatusError,
  setIdentityKey,
  setView,
  setWorkspace,
  identityAbortRef,
  explicitWindowCloseRef,
  resetScopedState,
  resetDnd,
  clearRemoteViews,
  clearLaunchTimers,
  foregroundSessionIds,
  platformSessions,
  eventsBySession,
  residentAgents,
  sessionCasesBySession,
  lastResidentSyncSigRef,
  loadedSessionCaseIdsRef,
  seenSessionNoticeCaseKeysRef,
  lastSessionCaseFetchAtRef,
  refreshResidentAgents,
  loadSessionCases,
  toast,
}: UseShellLifecycleParams) {
  useEffect(() => {
    if (api.hasLegacyCredential) {
      setAuthPhase('authenticated')
      setAuthStatusError(null)
      return
    }
    const controller = new AbortController()
    let activeFlag = true
    setAuthPhase(api.currentUser ? 'authenticated' : 'checking')
    setAuthStatusError(null)
    void Promise.all([
      api.authStatus(controller.signal).then((status) => {
        if (activeFlag) setAuthStatus(status)
      }).catch((caught) => {
        if (activeFlag && !controller.signal.aborted) setAuthStatusError(errorMessage(caught))
      }),
      api.me(controller.signal).then(() => {
        if (activeFlag) setAuthPhase('authenticated')
      }).catch((caught) => {
        if (!activeFlag || controller.signal.aborted) return
        if (caught instanceof ApiError && caught.code === 'AUTH_RECHECK_REQUIRED' && api.currentUser) return
        if (caught instanceof ApiError && caught.status === 401) {
          setAuthPhase('unauthenticated')
        } else {
          setAuthPhase('unauthenticated')
          setAuthStatusError((prev) => prev ?? errorMessage(caught))
        }
      }),
    ])
    return () => {
      activeFlag = false
      controller.abort()
    }
  }, [api, authCheckRevision, setAuthPhase, setAuthStatus, setAuthStatusError])

  useEffect(() => {
    if (!remoteEnabled) return
    if (remoteLaunch.resource) {
      setWorkspace((current) => openResource(current, remoteLaunch.resource!))
      setRemoteLaunch({})
      const url = new URL(window.location.href)
      url.searchParams.delete('view')
      url.searchParams.delete('resource')
      window.history.replaceState(null, '', url)
    } else if (remoteLaunch.invalid) {
      toast.error('远程工作区链接无效，请从资源列表重新打开。')
      setRemoteLaunch({})
    }
  }, [remoteEnabled, remoteLaunch, setRemoteLaunch, setWorkspace, toast])

  useEffect(() => {
    setIdentityKey(api.identityKey)
    const unsubscribe = api.subscribeIdentity(() => {
      resetScopedState()
      setIdentityKey(api.identityKey)
      setAuthPhase(api.hasLegacyCredential || api.currentUser ? 'authenticated' : 'unauthenticated')
      setView(null)
    })
    return () => { unsubscribe() }
  }, [api, resetScopedState, setAuthPhase, setIdentityKey, setView])

  useEffect(() => {
    if (unreadWarning) toast.warning(unreadWarning, { id: 'unread-warning' })
    else toast.dismiss('unread-warning')
  }, [unreadWarning, toast])

  useEffect(() => {
    if (isPopoutMode) return
    const tabElement = document.getElementById(`tab-${activeTabId}`)
    tabElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId, isPopoutMode])

  useEffect(() => {
    if (!accountLocked) return
    identityAbortRef.current.abort()
    identityAbortRef.current = new AbortController()
    resetDnd()
    clearRemoteViews()
    clearLaunchTimers()
  }, [accountLocked, clearLaunchTimers, clearRemoteViews, identityAbortRef, resetDnd])

  useEffect(() => {
    if (!api.currentUser || api.hasLegacyCredential) return
    const verify = () => { if (document.visibilityState !== 'hidden') void api.checkAccountInBackground() }
    window.addEventListener('focus', verify)
    window.addEventListener('pageshow', verify)
    document.addEventListener('visibilitychange', verify)
    return () => {
      window.removeEventListener('focus', verify)
      window.removeEventListener('pageshow', verify)
      document.removeEventListener('visibilitychange', verify)
    }
  }, [api, identityKey])

  useEffect(() => {
    if (!hasUnsavedWork) return
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (!explicitWindowCloseRef.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', preventLoss)
    return () => window.removeEventListener('beforeunload', preventLoss)
  }, [explicitWindowCloseRef, hasUnsavedWork])

  useLiveSessionCasesSync({
    api,
    authPhase,
    accountLocked,
    publicShareToken,
    foregroundSessionIds,
    platformSessions,
    eventsBySession,
    residentAgents,
    sessionCasesBySession,
    lastResidentSyncSigRef,
    loadedSessionCaseIdsRef,
    seenSessionNoticeCaseKeysRef,
    lastSessionCaseFetchAtRef,
    refreshResidentAgents,
    loadSessionCases,
  })

  useEffect(() => {
    if (authPhase !== 'authenticated' || !emailActionAwaitingLogin) return
    const restored = emailActionToken || readPendingEmailActionToken()
    if (restored) {
      setEmailActionToken(restored)
      setEmailActionAwaitingLogin(false)
    }
  }, [authPhase, emailActionAwaitingLogin, emailActionToken, setEmailActionAwaitingLogin, setEmailActionToken])
}
