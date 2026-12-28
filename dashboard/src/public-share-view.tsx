import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Globe, Lock, Radio } from 'lucide-react'
import { ApiError, publicShareAttachmentUrl } from './api'
import type { PlatformApi } from './api'
import type { Machine, MessageInput, PresenceViewer, PublicShareOpenResult, SendMessageResult, Session, SessionEvent, SessionShare, User } from './types'
import type { HistoryWindow } from './use-history-pages'
import type { EarlierHistory } from './use-earlier-history'
import { BrandMark } from './brand-mark'
import { Conversation } from './conversation'
import { SessionPresenceBar, getStableTabId, isSelfViewer, useShareReadingPosition } from './session-presence'
import { errorMessage, mergeEvents } from './use-platform'
import { Button, Notice } from './ui'
import './session-sharing.css'

const VISITOR_ID_KEY = 'ai-builder:visitor-id'
const VISITOR_NAME_KEY = 'ai-builder:visitor-name'
const PUBLIC_POLL_MS = 2_500
const FOCUS_THROTTLE_MS = 800
const SHARE_EXPIRED_NOTICE = '此分享已到期或已被创建者撤销，已停止同步。'

// Deduplicate concurrent opens (e.g. React StrictMode double-mount) so maxViews is only consumed once.
const inFlightPublicOpens = new Map<string, Promise<PublicShareOpenResult>>()

function earlierWindow(page: { events: SessionEvent[]; hasEarlier?: boolean; partialTurn?: boolean }): HistoryWindow | undefined {
  if (page.hasEarlier) return { before: page.events[0].sequence, partialTurn: !!page.partialTurn, loading: false }
}

function isShareExpiredError(caught: unknown): boolean {
  return caught instanceof ApiError && (caught.status === 410 || caught.code === 'SHARE_EXPIRED')
}

function getOrCreateVisitorId(): string {
  try {
    const saved = window.localStorage.getItem(VISITOR_ID_KEY)
    if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved
    const bytes = crypto.getRandomValues(new Uint8Array(6))
    const next = `vis_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
    window.localStorage.setItem(VISITOR_ID_KEY, next)
    return next
  } catch {
    return `vis_${Math.random().toString(36).slice(2, 10)}`
  }
}

function getDefaultVisitorName(visitorId: string): string {
  try {
    const saved = window.localStorage.getItem(VISITOR_NAME_KEY)?.trim()
    if (saved) return saved
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return `访客 · ${visitorId.slice(-4).toUpperCase()}`
}

export function PublicShareView({
  api,
  shareToken,
  currentUser,
  onEnterWorkspace,
}: {
  api: PlatformApi
  shareToken: string
  currentUser?: User
  onEnterWorkspace: (sessionId?: string) => void
}) {
  const [visitorId] = useState(getOrCreateVisitorId)
  const [tabId] = useState(getStableTabId)
  const [visitorName, setVisitorName] = useState(() => getDefaultVisitorName(visitorId))
  const [shareFocus, setShareFocus] = useShareReadingPosition()
  const [focusSequence, setFocusSequence] = useState(0)
  const presenceActionsRef = useRef<{
    describeFocus: (focusSeq: number) => string
    jumpToSequence: (focusSeq: number) => void
  } | null>(null)

  const [loading, setLoading] = useState(true)
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const [share, setShare] = useState<SessionShare | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [earlier, setEarlier] = useState<HistoryWindow>()
  const [events, setEvents] = useState<SessionEvent[]>([])
  const [viewers, setViewers] = useState<PresenceViewer[]>([])
  const [viewToken, setViewToken] = useState<string | null>(null)
  const [me, setMe] = useState<PresenceViewer | null>(null)
  const [sending, setSending] = useState(false)

  const selfViewerKey = me?.key ?? `visitor:${visitorId}`
  const hasOtherViewers = useMemo(
    () => viewers.some((viewer) => !isSelfViewer(viewer, currentUser?.id, selfViewerKey)),
    [viewers, currentUser?.id, selfViewerKey],
  )

  const nextSequenceRef = useRef(0)
  const pollingRef = useRef<string | null>(null)
  const catchUpRef = useRef(false)
  const pendingUrgentFocusRef = useRef<number | null>(null)
  const lastSentFocusRef = useRef<number | null>(null)
  const expiredRef = useRef(false)
  expiredRef.current = expired
  const visitorNameRef = useRef(visitorName)
  visitorNameRef.current = visitorName
  const viewTokenRef = useRef(viewToken)
  viewTokenRef.current = viewToken
  const effectiveFocus = shareFocus ? focusSequence : 0
  const effectiveFocusRef = useRef(effectiveFocus)
  effectiveFocusRef.current = effectiveFocus
  const hasOtherViewersRef = useRef(hasOtherViewers)
  hasOtherViewersRef.current = hasOtherViewers
  const prevShareFocusRef = useRef(shareFocus)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setFatalError(null)
    setPollError(null)
    setExpired(false)
    expiredRef.current = false
    setShare(null)
    setSession(null)
    setEvents([])
    setEarlier(undefined)
    catchUpRef.current = false
    pollingRef.current = null
    setViewers([])
    setViewToken(null)
    setMe(null)
    setFocusSequence(0)
    nextSequenceRef.current = 0
    lastSentFocusRef.current = null
    pendingUrgentFocusRef.current = null

    const openKey = `${shareToken}:${visitorId}`
    let pending = inFlightPublicOpens.get(openKey)
    if (!pending) {
      pending = api.openPublicShare({
        shareToken,
        visitorId,
        visitorName: visitorNameRef.current,
        tabId,
      })
      inFlightPublicOpens.set(openKey, pending)
      const clearInFlight = () => {
        if (inFlightPublicOpens.get(openKey) === pending) {
          inFlightPublicOpens.delete(openKey)
        }
      }
      void pending.then(clearInFlight, clearInFlight)
    }

    void pending
      .then((res) => {
        if (cancelled) return
        setShare(res.share)
        setSession(res.session)
        setEvents(res.events)
        setEarlier(earlierWindow(res))
        catchUpRef.current = !!res.hasMore && res.nextSequence > 0
        setViewers(res.viewers)
        setViewToken(res.viewToken)
        setMe(res.me)
        nextSequenceRef.current = res.nextSequence
      })
      .catch((caught) => {
        if (!cancelled) setFatalError(errorMessage(caught))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [api, shareToken, visitorId, tabId])

  const markExpired = useCallback(() => {
    expiredRef.current = true
    pendingUrgentFocusRef.current = null
    setExpired(true)
    setPollError(null)
  }, [])

  const earlierHistory = useMemo<EarlierHistory | undefined>(() => {
    if (!earlier || expired) return
    return {
      ...earlier,
      load: () => setEarlier(current => current && current.before === earlier.before
        ? { ...current, loading: true, error: undefined }
        : current),
    }
  }, [earlier, expired])

  // Earlier pages only extend the transcript. They must never rewind live
  // polling or replace a more recent session status and presence snapshot.
  const before = earlier?.loading ? earlier.before : undefined
  const sessionId = session?.id
  useEffect(() => {
    if (!viewToken || !sessionId || !before || expired) return
    const controller = new AbortController()
    const { signal } = controller
    void api.pollPublicShare({ shareToken, viewToken, visitorId, tabId, beforeSequence: before }, signal)
      .then(page => {
        if (signal.aborted || expiredRef.current) return
        if (page.session.id !== sessionId) throw new Error('分享会话已变更，请刷新后重试。')
        setEvents(current => page.events.concat(current))
        setEarlier(earlierWindow(page))
      })
      .catch(caught => {
        if (signal.aborted) return
        if (isShareExpiredError(caught)) markExpired()
        else setEarlier(current => current && { ...current, loading: false, error: errorMessage(caught) })
      })
    return () => controller.abort()
  }, [api, before, sessionId, shareToken, viewToken, visitorId, tabId, expired, markExpired])

  const pollOnce = useCallback(async (
    signal?: AbortSignal,
    options?: { overrideFocus?: number; urgent?: boolean },
  ) => {
    const token = viewTokenRef.current
    if (!token || expiredRef.current) return
    const focusSeq = options?.overrideFocus ?? effectiveFocusRef.current
    if (pollingRef.current === token) {
      if (options?.urgent) pendingUrgentFocusRef.current = focusSeq
      return
    }
    pollingRef.current = token
    const afterSequence = nextSequenceRef.current
    lastSentFocusRef.current = focusSeq
    try {
      const res = await api.pollPublicShare(
        {
          shareToken,
          viewToken: token,
          afterSequence,
          visitorId,
          visitorName: visitorNameRef.current,
          tabId,
          focusSequence: focusSeq,
        },
        signal,
      )
      if (signal?.aborted || token !== viewTokenRef.current || expiredRef.current) return
      setSession(res.session)
      setViewers(res.viewers)
      nextSequenceRef.current = Math.max(nextSequenceRef.current, res.nextSequence)
      if (res.events.length > 0) {
        setEvents((current) => mergeEvents(current, res.events))
      }
      setPollError(null)
      if (res.hasMore && res.nextSequence > afterSequence && document.visibilityState !== 'hidden') {
        pendingUrgentFocusRef.current ??= effectiveFocusRef.current
      }
    } catch (caught) {
      if (signal?.aborted || token !== viewTokenRef.current || expiredRef.current) return
      if (isShareExpiredError(caught)) {
        markExpired()
      } else {
        setPollError(errorMessage(caught))
      }
    } finally {
      if (pollingRef.current === token) pollingRef.current = null
      if (token === viewTokenRef.current && !signal?.aborted && !expiredRef.current && pendingUrgentFocusRef.current !== null) {
        const queuedFocus = pendingUrgentFocusRef.current
        pendingUrgentFocusRef.current = null
        void pollOnce(signal, { overrideFocus: queuedFocus, urgent: true })
      }
    }
  }, [api, shareToken, visitorId, tabId, markExpired])

  useEffect(() => {
    if (!viewToken || expired) return
    const controller = new AbortController()
    if (catchUpRef.current) {
      catchUpRef.current = false
      void pollOnce(controller.signal)
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void pollOnce(controller.signal)
      }
    }, PUBLIC_POLL_MS)
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') void pollOnce(controller.signal)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      if (!expiredRef.current) {
        void api.pollPublicShare({
          shareToken,
          viewToken,
          afterSequence: nextSequenceRef.current,
          visitorId,
          visitorName: visitorNameRef.current,
          tabId,
          leave: true,
        }).catch(() => {})
      }
    }
  }, [api, shareToken, viewToken, visitorId, tabId, expired, pollOnce])

  // Immediately clear or publish reading position when toggling the switch.
  useEffect(() => {
    const prev = prevShareFocusRef.current
    prevShareFocusRef.current = shareFocus
    if (prev === shareFocus || !viewToken || expired) return
    if (!shareFocus) {
      void pollOnce(undefined, { overrideFocus: 0, urgent: true })
    } else if (hasOtherViewersRef.current && focusSequence > 0) {
      void pollOnce(undefined, { overrideFocus: focusSequence, urgent: true })
    }
  }, [shareFocus, viewToken, expired, focusSequence, pollOnce])

  // Throttled focus reporting on scroll ONLY when other viewers are online and sharing is enabled.
  useEffect(() => {
    if (!viewToken || expired || !shareFocus || !hasOtherViewers || focusSequence <= 0) return
    if (lastSentFocusRef.current === focusSequence) return
    const timer = window.setTimeout(() => {
      if (hasOtherViewersRef.current && effectiveFocusRef.current > 0) {
        void pollOnce(undefined, { overrideFocus: effectiveFocusRef.current })
      }
    }, FOCUS_THROTTLE_MS)
    return () => window.clearTimeout(timer)
  }, [viewToken, expired, shareFocus, hasOtherViewers, focusSequence, pollOnce])

  const canWrite = Boolean(!expired && share && share.contentMode === 'live' && share.permission === 'write')

  const syntheticMachine = useMemo<Machine | undefined>(() => {
    if (!session) return undefined
    return {
      id: session.machineId || 'shared-machine',
      name: '共享会话',
      os: '',
      arch: '',
      version: '',
      instanceId: 'shared',
      capacity: 1,
      roots: [],
      harnesses: [{
        id: session.harnessId,
        name: session.harnessId,
        protocol: 'acp',
        available: true,
        capabilities: session.capabilities,
      }],
      lastSeen: session.updatedAt,
      online: true,
      revoked: false,
    }
  }, [session])

  const readOnlyNotice = useMemo(() => {
    if (expired) return SHARE_EXPIRED_NOTICE
    if (!share || canWrite) return undefined
    if (share.contentMode === 'snapshot') {
      return `当前为静态快照（截止至序号 #${share.upToSequence ?? 0}）`
    }
    return '当前为只读分享视图'
  }, [expired, share, canWrite])

  const resolveAttachmentUrl = useCallback(
    (assetId: string, preview: boolean) =>
      publicShareAttachmentUrl(api.origin, assetId, {
        shareToken,
        viewToken: viewToken ?? '',
        visitorId,
        preview,
      }),
    [api.origin, shareToken, viewToken, visitorId],
  )

  async function handleSendMessage(payload: MessageInput): Promise<SendMessageResult | null> {
    if (!canWrite || !viewToken || sending || expiredRef.current) return null
    setSending(true)
    try {
      const result = await api.sendPublicShareMessage({
        shareToken,
        viewToken,
        text: payload.text,
        visitorId,
        visitorName: visitorNameRef.current,
        ...(payload.queueIfBusy ? { queueIfBusy: true } : {}),
      })
      if (viewToken === viewTokenRef.current) void pollOnce(undefined, { urgent: true })
      return result
    } catch (caught) {
      if (viewToken !== viewTokenRef.current) return null
      if (isShareExpiredError(caught)) {
        markExpired()
        return null
      }
      throw caught
    } finally {
      setSending(false)
    }
  }

  function saveNickname(rawDraft: string) {
    const trimmed = rawDraft.trim().slice(0, 48)
    const next = trimmed || `访客 · ${visitorId.slice(-4).toUpperCase()}`
    visitorNameRef.current = next
    setVisitorName(next)
    try {
      window.localStorage.setItem(VISITOR_NAME_KEY, next)
    } catch {
      // Ignore storage errors.
    }
    void pollOnce()
  }

  const isAnonymousViewer = Boolean(!currentUser && (me?.isAnonymous ?? true))

  const selfFallbackViewer = useMemo<PresenceViewer>(() => {
    const role: PresenceViewer['role'] = me?.role
      ?? (currentUser?.id && share?.ownerId && currentUser.id === share.ownerId
        ? 'owner'
        : share?.permission === 'write' && share?.contentMode === 'live'
          ? 'write'
          : 'read')
    if (currentUser) {
      return {
        key: me?.key ?? currentUser.id,
        userId: currentUser.id,
        name: currentUser.name,
        avatar: currentUser.avatar,
        isAnonymous: false,
        role,
        lastSeenAt: me?.lastSeenAt ?? new Date().toISOString(),
        ...(effectiveFocus > 0 ? { focusSequence: effectiveFocus } : {}),
      }
    }
    return {
      key: selfViewerKey,
      name: visitorName,
      isAnonymous: true,
      role,
      lastSeenAt: me?.lastSeenAt ?? new Date().toISOString(),
      ...(effectiveFocus > 0 ? { focusSequence: effectiveFocus } : {}),
    }
  }, [me, currentUser, share?.ownerId, share?.permission, share?.contentMode, selfViewerKey, visitorName, effectiveFocus])

  return (
    <main className="public-share-shell" aria-label="公开分享会话">
      <header className="public-share-bar">
        <div className="public-share-brand">
          <BrandMark size={24} />
          <strong>ForkSelf</strong>
          {share ? (
            <span className="role-pill">
              {expired ? (
                <>
                  <Lock size={11} aria-hidden="true" />
                  <span>已失效</span>
                </>
              ) : share.contentMode === 'snapshot' ? (
                <>
                  <Lock size={11} aria-hidden="true" />
                  <span>静态快照</span>
                </>
              ) : share.permission === 'write' ? (
                <>
                  <Radio size={11} aria-hidden="true" />
                  <span>实时协同</span>
                </>
              ) : (
                <>
                  <Globe size={11} aria-hidden="true" />
                  <span>实时只读</span>
                </>
              )}
            </span>
          ) : null}
        </div>
        <div className="public-share-bar-actions">
          <SessionPresenceBar
            viewers={viewers}
            currentUserId={currentUser?.id}
            selfViewerKey={selfViewerKey}
            alwaysShowSelf
            selfFallbackViewer={selfFallbackViewer}
            visitorNicknameEditor={isAnonymousViewer ? { name: visitorName, onSave: saveNickname } : undefined}
            shareFocus={shareFocus}
            onShareFocusChange={!expired && share?.contentMode === 'live' ? setShareFocus : undefined}
            describeFocus={(seq) => presenceActionsRef.current?.describeFocus(seq) ?? `正在看 #${seq}`}
            onJumpToSequence={(seq) => presenceActionsRef.current?.jumpToSequence(seq)}
          />
          {currentUser ? (
            <Button variant="quiet" size="sm" onClick={() => onEnterWorkspace(session?.id)}>
              进入工作台查看
              <ArrowRight size={13} />
            </Button>
          ) : null}
        </div>
      </header>

      {expired && session ? (
        <div className="public-share-expired-banner">
          <Notice tone="warning">{SHARE_EXPIRED_NOTICE}</Notice>
        </div>
      ) : null}

      <div className="public-share-body">
        {loading ? (
          <div className="public-share-state">
            <div className="public-share-state-card" role="status">
              <h2>正在打开分享会话…</h2>
              <p>正在加载会话记录与在线状态。</p>
            </div>
          </div>
        ) : fatalError || !session || !share ? (
          <div className="public-share-state">
            <div className="public-share-state-card" role="alert">
              <h2>无法访问此分享链接</h2>
              <p>{fatalError || '此分享链接无效、已过期或已达到最大阅读次数。'}</p>
              <Button variant="primary" size="sm" onClick={() => onEnterWorkspace(session?.id)}>
                {currentUser ? '进入工作台查看' : '进入工作台'}
              </Button>
            </div>
          </div>
        ) : (
          <Conversation
            session={session}
            machine={syntheticMachine}
            currentUser={currentUser}
            selfViewerKey={selfViewerKey}
            events={events}
            historyReady
            earlierHistory={earlierHistory}
            eventError={pollError}
            busy={sending}
            readOnly={!canWrite}
            readOnlyNotice={readOnlyNotice}
            hideContextPopover
            hidePresenceBar
            onRegisterPresenceActions={(actions) => {
              presenceActionsRef.current = actions
            }}
            viewers={viewers}
            shareFocus={shareFocus}
            onShareFocusChange={setShareFocus}
            onFocusSequenceChange={setFocusSequence}
            apiOrigin={api.origin}
            attachmentUrl={viewToken ? resolveAttachmentUrl : undefined}
            onAction={async () => false}
            allowSteer={false}
            onSendMessage={canWrite ? handleSendMessage : undefined}
            onMachine={() => {}}
            showTitle
          />
        )}
      </div>
    </main>
  )
}
