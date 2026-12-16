import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { PlatformApi } from './api'
import type { PrimarySection } from './primary-navigation'
import type { ToastApi } from './toast'
import type { Session } from './types'
import { openResource } from './workspace-state'
import type { OpenPlacement, Resource, WorkspaceState } from './workspace-state'
import {
  buildPopoutSessionUrl,
  createRandomToken,
  openAccountWindowChannel,
  parsePopoutLaunchParams,
} from './workspace-window-sync'
import type { ParsedPopoutLaunch, WindowChannelHandle } from './workspace-window-sync'

export type RemoteSessionView = {
  windowId: string
  sessionId: string
  hasDirtyDraft: boolean
}

export type RemoteViewEntry = RemoteSessionView & {
  label: string
}

export function useWindowSync(options: {
  api: PlatformApi
  identityKey: string
  accountViewScope: string | null
  popoutLaunch: ParsedPopoutLaunch
  setPopoutLaunch: Dispatch<SetStateAction<ParsedPopoutLaunch>>
  isPopoutMode: boolean
  sessions: readonly Session[]
  sessionsLoaded: boolean
  retainedSharedSessions: Record<string, Session>
  allSessions: readonly Session[]
  popoutDirty: boolean
  unsavedWorkRef: RefObject<boolean>
  explicitWindowCloseRef: RefObject<boolean>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  setSection: Dispatch<SetStateAction<PrimarySection>>
  open: (resource: Resource, placement?: OpenPlacement) => void
  toast: ToastApi
}) {
  const {
    api,
    identityKey,
    accountViewScope,
    popoutLaunch,
    setPopoutLaunch,
    isPopoutMode,
    sessions,
    sessionsLoaded,
    retainedSharedSessions,
    allSessions,
    popoutDirty,
    unsavedWorkRef,
    explicitWindowCloseRef,
    setWorkspace,
    setSection,
    open,
    toast,
  } = options

  const [managedWindowSessionId] = useState(() => {
    const route = parsePopoutLaunchParams(window.location.search)
    return route.mode === 'session' || route.mode === 'workspace' ? route.sessionId : null
  })
  const [remoteViews, setRemoteViews] = useState<Record<string, RemoteSessionView>>({})
  const [popoutClosePrompt, setPopoutClosePrompt] = useState(false)
  const [popoutHighlight, setPopoutHighlight] = useState(false)

  const selfWindowIdRef = useRef<string>(createRandomToken())
  const windowChannelRef = useRef<WindowChannelHandle | null>(null)
  const launchTimersRef = useRef<Map<string, number>>(new Map())

  const clearLaunchTimers = useCallback(() => {
    for (const timer of launchTimersRef.current.values()) window.clearTimeout(timer)
    launchTimersRef.current.clear()
  }, [])

  useEffect(() => () => clearLaunchTimers(), [clearLaunchTimers])

  const authorizedPopoutSession = useMemo(() => {
    if (popoutLaunch.mode !== 'session' || api.hasLegacyCredential || !api.currentUser || !sessionsLoaded) return null
    return sessions.find((item) => item.id === popoutLaunch.sessionId)
      ?? (api.getShareViewToken(popoutLaunch.sessionId) ? retainedSharedSessions[popoutLaunch.sessionId] : undefined)
      ?? null
  }, [popoutLaunch, api, sessionsLoaded, sessions, retainedSharedSessions])

  const managedWindowSession = sessionsLoaded && !api.hasLegacyCredential && api.currentUser
    ? sessions.find((session) => session.id === managedWindowSessionId)
    : undefined
  const managedSessionId = managedWindowSession?.id ?? null
  const managedLaunchId = popoutLaunch.mode === 'session' ? popoutLaunch.launchId : undefined

  useEffect(() => {
    if (popoutLaunch.mode !== 'workspace' || !sessionsLoaded) return
    const routed = sessions.find((session) => session.id === popoutLaunch.sessionId)
    if (routed) {
      setWorkspace((current) => openResource(current, { kind: 'session', sessionId: routed.id }))
      setPopoutLaunch({ mode: 'none' })
    } else {
      setPopoutLaunch({ mode: 'invalid' })
    }
  }, [popoutLaunch, sessionsLoaded, sessions, setWorkspace, setPopoutLaunch])

  useEffect(() => {
    if (!accountViewScope || !api.currentUser?.id) return
    const currentOrigin = api.origin
    const currentAccountId = api.currentUser.id
    const currentIdentity = api.identityKey
    const selfWindowId = selfWindowIdRef.current
    let disposed = false
    const channel = openAccountWindowChannel(currentOrigin, currentAccountId, selfWindowId, async (msg) => {
      if (!await api.confirmAccountActor() || disposed || !api.accountVerified || api.identityKey !== currentIdentity || api.currentUser?.id !== currentAccountId) return
      if (msg.type === 'child-ready' || msg.type === 'view-state') {
        if (msg.type === 'child-ready' && msg.launchId) {
          const timer = launchTimersRef.current.get(msg.launchId)
          if (timer !== undefined) {
            window.clearTimeout(timer)
            launchTimersRef.current.delete(msg.launchId)
          }
        }
        toast.dismiss(`popout-${msg.sessionId}`)
        if (!isPopoutMode) {
          setRemoteViews((current) => ({
            ...current,
            [msg.senderWindowId]: {
              windowId: msg.senderWindowId,
              sessionId: msg.sessionId,
              hasDirtyDraft: msg.hasDirtyDraft,
            },
          }))
        }
      } else if (msg.type === 'view-closed') {
        setRemoteViews((current) => {
          if (!(msg.senderWindowId in current)) return current
          const next = { ...current }
          delete next[msg.senderWindowId]
          return next
        })
      } else if (msg.type === 'ping-views' && managedSessionId) {
        channel.send({
          version: 1,
          type: 'view-state',
          origin: currentOrigin,
          accountId: currentAccountId,
          senderWindowId: selfWindowId,
          sessionId: managedSessionId,
          hasDirtyDraft: unsavedWorkRef.current,
        })
      } else if (msg.type === 'request-focus' && msg.targetWindowId === selfWindowId && managedSessionId === msg.sessionId) {
        try { window.focus() } catch { /* Browser focus policy may ignore script requests. */ }
        setPopoutHighlight(true)
        window.setTimeout(() => setPopoutHighlight(false), 1200)
        channel.send({
          version: 1,
          type: 'focus-ack',
          origin: currentOrigin,
          accountId: currentAccountId,
          senderWindowId: selfWindowId,
          targetWindowId: msg.senderWindowId,
          sessionId: msg.sessionId,
          focused: typeof document.hasFocus === 'function' ? document.hasFocus() : false,
        })
      } else if (msg.type === 'focus-ack' && !isPopoutMode && msg.targetWindowId === selfWindowId) {
        if (!msg.focused) {
          toast.info('已通知独立会话视图高亮；若浏览器限制切换焦点，请手动切至对应窗口。')
        }
      } else if (msg.type === 'request-close' && msg.targetWindowId === selfWindowId && managedSessionId === msg.sessionId) {
        if (unsavedWorkRef.current) {
          setPopoutClosePrompt(true)
          channel.send({
            version: 1,
            type: 'close-result',
            origin: currentOrigin,
            accountId: currentAccountId,
            senderWindowId: selfWindowId,
            targetWindowId: msg.senderWindowId,
            sessionId: msg.sessionId,
            outcome: 'dirty_blocked',
          })
          return
        }
        try { window.close() } catch { /* Ignore */ }
        window.setTimeout(() => {
          if (!window.closed) {
            toast.info('浏览器限制脚本关闭此标签页，请手动关闭。')
            channel.send({
              version: 1,
              type: 'close-result',
              origin: currentOrigin,
              accountId: currentAccountId,
              senderWindowId: selfWindowId,
              targetWindowId: msg.senderWindowId,
              sessionId: msg.sessionId,
              outcome: 'manual_close_needed',
            })
          }
        }, 80)
      } else if (msg.type === 'close-result' && !isPopoutMode && msg.targetWindowId === selfWindowId) {
        if (msg.outcome === 'dirty_blocked') {
          toast.info('该独立视图包含未发送的草稿，已保留视图，请切至对应窗口确认。')
        } else if (msg.outcome === 'manual_close_needed') {
          toast.info('已移除独立视图关联；浏览器限制脚本关闭标签页，请手动关闭。')
        }
      }
    })
    windowChannelRef.current = channel
    if (!isPopoutMode) {
      channel.send({
        version: 1,
        type: 'ping-views',
        origin: currentOrigin,
        accountId: currentAccountId,
        senderWindowId: selfWindowId,
      })
    }
    return () => {
      disposed = true
      if (windowChannelRef.current === channel) windowChannelRef.current = null
      channel.close()
    }
  }, [accountViewScope, api, api.origin, api.currentUser?.id, identityKey, isPopoutMode, managedSessionId, toast, unsavedWorkRef])

  useEffect(() => {
    if (!managedSessionId || !accountViewScope || !api.currentUser?.id) return
    const currentOrigin = api.origin
    const currentAccountId = api.currentUser.id
    const currentIdentity = api.identityKey
    const selfWindowId = selfWindowIdRef.current
    let disposed = false
    void api.confirmAccountActor().then((confirmed) => {
      if (confirmed && !disposed && api.accountVerified && api.identityKey === currentIdentity && api.currentUser?.id === currentAccountId) {
        windowChannelRef.current?.send({
          version: 1,
          type: 'child-ready',
          origin: currentOrigin,
          accountId: currentAccountId,
          senderWindowId: selfWindowId,
          ...(managedLaunchId ? { launchId: managedLaunchId } : {}),
          sessionId: managedSessionId,
          hasDirtyDraft: popoutDirty,
        })
      }
    })
    const onPageHide = () => {
      windowChannelRef.current?.send({
        version: 1,
        type: 'view-closed',
        origin: currentOrigin,
        accountId: currentAccountId,
        senderWindowId: selfWindowId,
        sessionId: managedSessionId,
      })
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      disposed = true
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [managedSessionId, accountViewScope, api, api.origin, api.currentUser?.id, identityKey, managedLaunchId, popoutDirty])

  const exitPopoutToWorkspace = useCallback((focusSessionId?: string) => {
    const url = new URL(window.location.href)
    url.search = ''
    url.hash = ''
    if (focusSessionId) {
      url.searchParams.set('view', 'session')
      url.searchParams.set('session', focusSessionId)
    }
    window.history.replaceState(null, '', url)
    setPopoutLaunch({ mode: 'none' })
    setPopoutClosePrompt(false)
    if (focusSessionId) {
      setWorkspace((current) => openResource(current, { kind: 'session', sessionId: focusSessionId }))
      setSection('workspace')
    }
  }, [setPopoutLaunch, setWorkspace, setSection])

  const popoutSession = useCallback((sessionId: string) => {
    if (!allSessions.some((item) => item.id === sessionId)) {
      toast.error('无法打开独立视图：目标会话不存在或尚未加载。')
      return
    }
    if (api.hasLegacyCredential || !api.currentUser?.id) {
      toast.info('管理令牌直连不支持跨浏览器窗口共享，可在当前页新建标签查看。', {
        id: `popout-${sessionId}`,
        duration: 8000,
        action: { label: '在当前页新建标签打开', onClick: () => open({ kind: 'session', sessionId }, 'tab') },
      })
      return
    }
    const launchId = createRandomToken()
    const url = buildPopoutSessionUrl(window.location.href, sessionId, launchId)
    try {
      window.open(url, '_blank', 'noopener,noreferrer,popup=yes,width=980,height=740')
    } catch {
      toast.warning('浏览器阻止了打开新视图请求，请允许弹窗后重试。', {
        id: `popout-${sessionId}`,
        duration: 9000,
        action: { label: '在当前页新建标签打开', onClick: () => open({ kind: 'session', sessionId }, 'tab') },
      })
      return
    }
    toast.dismiss(`popout-${sessionId}`)
    const timeout = window.setTimeout(() => {
      launchTimersRef.current.delete(launchId)
      toast.warning('未确认新浏览器视图是否已打开，可能被浏览器弹窗策略拦截。', {
        id: `popout-${sessionId}`,
        duration: 9000,
        action: { label: '在当前页新建标签打开', onClick: () => open({ kind: 'session', sessionId }, 'tab') },
      })
    }, 2200)
    launchTimersRef.current.set(launchId, timeout)
  }, [allSessions, api, open, toast])

  const focusRemoteView = useCallback((remoteView: RemoteSessionView) => {
    if (!api.currentUser?.id) return
    windowChannelRef.current?.send({
      version: 1,
      type: 'request-focus',
      origin: api.origin,
      accountId: api.currentUser.id,
      senderWindowId: selfWindowIdRef.current,
      targetWindowId: remoteView.windowId,
      sessionId: remoteView.sessionId,
    })
  }, [api])

  const requestCloseRemoteView = useCallback((remoteView: RemoteSessionView) => {
    if (!api.currentUser?.id) return
    windowChannelRef.current?.send({
      version: 1,
      type: 'request-close',
      origin: api.origin,
      accountId: api.currentUser.id,
      senderWindowId: selfWindowIdRef.current,
      targetWindowId: remoteView.windowId,
      sessionId: remoteView.sessionId,
    })
  }, [api])

  const confirmPopoutClose = useCallback(async () => {
    if (!await api.confirmAccountActor()) return
    setPopoutClosePrompt(false)
    explicitWindowCloseRef.current = true
    try { window.close() } catch { /* Browser policy can require manual close. */ }
    window.setTimeout(() => {
      explicitWindowCloseRef.current = false
      if (!window.closed) toast.info('浏览器限制脚本关闭此标签页，请手动关闭。')
    }, 80)
  }, [api, explicitWindowCloseRef, toast])

  const remoteMenuEntries: RemoteViewEntry[] = useMemo(() => {
    return Object.values(remoteViews).map((remoteView) => ({
      ...remoteView,
      label: allSessions.find((item) => item.id === remoteView.sessionId)?.title ?? '会话视图',
    }))
  }, [remoteViews, allSessions])

  const clearRemoteViews = useCallback(() => {
    setRemoteViews({})
  }, [])

  const reset = useCallback(() => {
    windowChannelRef.current?.close()
    windowChannelRef.current = null
    clearLaunchTimers()
    setRemoteViews({})
    setPopoutClosePrompt(false)
  }, [clearLaunchTimers])

  return {
    authorizedPopoutSession,
    managedWindowSession,
    remoteViews,
    remoteMenuEntries,
    popoutClosePrompt,
    setPopoutClosePrompt,
    popoutHighlight,
    exitPopoutToWorkspace,
    popoutSession,
    focusRemoteView,
    requestCloseRemoteView,
    confirmPopoutClose,
    clearLaunchTimers,
    clearRemoteViews,
    reset,
  }
}
