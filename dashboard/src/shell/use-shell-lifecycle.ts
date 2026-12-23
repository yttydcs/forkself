import { useCallback, useEffect, useMemo } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import type { AuthStatus, ResidentAgent, Session } from '@/types'
import type { PrimarySection } from '@/primary-navigation'
import type { ToastApi } from '@/toast'
import { MAX_STREAM_SESSIONS } from '@/platform-stream'
import { errorMessage } from '@/use-platform'
import { activeWorkspace, openResource, panesOf } from '@/workspace-state'
import type { RemoteResource, WorkspaceState } from '@/workspace-state'
import { readPendingEmailActionToken } from './types'
import type { AuthPhase, ModalView, SharedOpenStatus } from './types'
import { useResidentSessionSync } from './use-shell-auth-and-data'
import { reconnectDelay, watchBrowserSession } from './browser-session'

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
  // Focusing a different split replaces the tab but leaves session membership intact.
  const openSessionIds = useMemo(() => {
    if (isPopoutMode) return JSON.stringify(popoutSessionId ? [popoutSessionId] : [])
    return JSON.stringify(workspace.tabs.flatMap((tab) =>
      panesOf(tab.root).flatMap((pane) => (pane.resource.kind === 'session' ? [pane.resource.sessionId] : [])),
    ))
  }, [isPopoutMode, popoutSessionId, workspace.tabs])
  const openSessionIdSet = useMemo(() => new Set<string>(JSON.parse(openSessionIds)), [openSessionIds])
  openSessionIdSetRef.current = openSessionIdSet
  const readySharedSessionIds = useMemo(
    () => Object.entries(sharedOpenState).filter(([, state]) => state === 'ready').map(([id]) => id),
    [sharedOpenState],
  )
  const pollableSubscribedIds = useMemo(() => {
    // Restoring a large workspace must not start a poll per hidden conversation.
    const sessions = new Set<string>()
    function subscribe(id: string) {
      const state = sharedOpenState[id]
      if (!(typeof state === 'object' && state !== null && 'error' in state)) sessions.add(id)
    }
    if (!isPopoutMode) {
      for (const pane of panesOf(active.root)) {
        if (pane.resource.kind === 'session') subscribe(pane.resource.sessionId)
      }
    }
    for (const id of openSessionIdSet) {
      if (sessions.size >= MAX_STREAM_SESSIONS) break
      subscribe(id)
    }
    return [...sessions]
  }, [active.root, isPopoutMode, openSessionIdSet, sharedOpenState])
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
  publicTableShareToken: string | null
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
  platformSessions: readonly Session[]
  residentAgents: readonly ResidentAgent[]
  lastResidentSyncSigRef: MutableRefObject<string>
  refreshResidentAgents: (signal?: AbortSignal) => Promise<void>
  toast: ToastApi
}

export function useShellLifecycle({
  api,
  authPhase,
  authCheckRevision,
  identityKey,
  accountLocked,
  publicShareToken,
  publicTableShareToken,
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
  platformSessions,
  residentAgents,
  lastResidentSyncSigRef,
  refreshResidentAgents,
  toast,
}: UseShellLifecycleParams) {
  useEffect(() => {
    if (api.hasLegacyCredential) {
      setAuthPhase('authenticated')
      setAuthStatusError(null)
      return
    }
    const controller = new AbortController()
    let attempt = 0
    let retry: number | undefined
    setAuthPhase(api.currentUser ? 'authenticated' : 'checking')
    const check = () => {
      retry = undefined
      const currentAttempt = attempt
      if (!attempt) setAuthStatusError(null)
      const status = api.authStatus(controller.signal).then(value => {
        if (!controller.signal.aborted && currentAttempt === attempt) setAuthStatus(value)
        return null
      }).catch(errorMessage)
      void api.me(controller.signal).then(() => {
        if (!controller.signal.aborted) setAuthPhase('authenticated')
      }).catch(async caught => {
        if (controller.signal.aborted || api.currentUser) return
        if (caught instanceof ApiError && caught.status === 401) {
          const error = await status
          if (controller.signal.aborted || api.currentUser) return
          setAuthStatusError(error)
          setAuthPhase('unauthenticated')
          return
        }
        setAuthStatusError(errorMessage(caught))
        retry = window.setTimeout(check, reconnectDelay(attempt++))
      })
    }
    const reconnect = () => {
      if (retry === undefined) return
      window.clearTimeout(retry)
      check()
    }
    window.addEventListener('online', reconnect)
    check()
    return () => {
      window.removeEventListener('online', reconnect)
      window.clearTimeout(retry)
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
    return watchBrowserSession(api, !publicShareToken && !publicTableShareToken && !emailActionToken)
  }, [api, identityKey, publicShareToken, publicTableShareToken, emailActionToken])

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

  useResidentSessionSync({
    api,
    authPhase,
    publicShareToken,
    platformSessions,
    residentAgents,
    lastResidentSyncSigRef,
    refreshResidentAgents,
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
