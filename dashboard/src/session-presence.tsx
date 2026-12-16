import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Edit3, LocateFixed, UserRound, X } from 'lucide-react'
import type { PlatformApi } from './api'
import type { PresenceViewer } from './types'
import { SwitchControl } from './form-controls'
import { UserAvatar, isSafeAvatarUrl } from './user-avatar'
import { Button, Tooltip, useFloatingPosition } from './ui'
import './session-sharing.css'

const MAX_VISIBLE_AVATARS = 6
const MAX_MESSAGE_READER_AVATARS = 3
const PRESENCE_POLL_MS = 8_000
const FOCUS_THROTTLE_MS = 800
const TAB_ID_STORAGE_KEY = 'ai-builder:presence-tab-id'
export const SHARE_READING_POSITION_KEY = 'ai-builder:share-reading-position'

const shareFocusListeners = new Set<() => void>()

export function getStableTabId(): string {
  try {
    const existing = window.sessionStorage.getItem(TAB_ID_STORAGE_KEY)
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing
    const bytes = crypto.getRandomValues(new Uint8Array(8))
    const next = `tab_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
    window.sessionStorage.setItem(TAB_ID_STORAGE_KEY, next)
    return next
  } catch {
    return `tab_${Math.random().toString(36).slice(2, 12)}`
  }
}

export function isSelfViewer(
  viewer: PresenceViewer,
  currentUserId?: string,
  selfViewerKey?: string,
): boolean {
  if (selfViewerKey && viewer.key === selfViewerKey) return true
  if (currentUserId && (viewer.userId === currentUserId || viewer.key === currentUserId)) return true
  return false
}

function readShareReadingPosition(): boolean {
  try {
    const saved = window.localStorage.getItem(SHARE_READING_POSITION_KEY)
    if (saved === 'false' || saved === '0') return false
    return true
  } catch {
    return true
  }
}

export function setShareReadingPosition(next: boolean): void {
  try {
    window.localStorage.setItem(SHARE_READING_POSITION_KEY, next ? 'true' : 'false')
  } catch {
    // Ignore storage errors in restricted environments.
  }
  for (const listener of shareFocusListeners) listener()
}

export function useShareReadingPosition(): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = useState(readShareReadingPosition)
  useEffect(() => {
    const sync = () => setEnabled(readShareReadingPosition())
    shareFocusListeners.add(sync)
    const onStorage = (event: StorageEvent) => {
      if (event.key === SHARE_READING_POSITION_KEY) sync()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      shareFocusListeners.delete(sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return [enabled, setShareReadingPosition]
}

export function presenceRoleLabel(viewer: PresenceViewer): string {
  if (viewer.role === 'owner') return '创建者'
  if (viewer.isAnonymous) return viewer.role === 'write' ? '匿名访客 · 可写' : '匿名访客'
  return viewer.role === 'write' ? '协同可写' : '只读'
}

function viewerInitial(name: string): string {
  const clean = name.trim()
  return clean ? Array.from(clean)[0]!.toUpperCase() : '?'
}

function ViewerAvatarBubble({
  viewer,
  size,
  className,
}: {
  viewer: PresenceViewer
  size: number
  className: string
}) {
  const isAnon = Boolean(viewer.isAnonymous)
  const hasPhoto = !isAnon && isSafeAvatarUrl(viewer.avatar)
  return (
    <span className={`${className}${isAnon ? ' is-anonymous' : ''}`} aria-hidden="true">
      {isAnon ? (
        <UserRound size={Math.round(size * 0.54)} strokeWidth={1.7} />
      ) : hasPhoto ? (
        <UserAvatar user={{ name: viewer.name, avatar: viewer.avatar }} size={size} iconSize={Math.round(size * 0.55)} />
      ) : (
        <span>{viewerInitial(viewer.name)}</span>
      )}
    </span>
  )
}

export function MessagePresenceReaders({
  readers,
}: {
  readers: readonly PresenceViewer[]
}) {
  if (!readers.length) return null
  const visible = readers.slice(0, MAX_MESSAGE_READER_AVATARS)
  const overflow = readers.length - visible.length
  const names = readers.length <= MAX_MESSAGE_READER_AVATARS
    ? readers.map((viewer) => viewer.name).join('、')
    : `${visible.map((viewer) => viewer.name).join('、')} 等 ${readers.length} 人`
  const label = `${names} 正在查看此处`

  return (
    <Tooltip content={label}>
      <span className="message-presence-readers" aria-label={label}>
        {visible.map((viewer) => (
          <ViewerAvatarBubble
            key={viewer.key}
            viewer={viewer}
            size={18}
            className="message-presence-avatar"
          />
        ))}
        {overflow > 0 ? (
          <span className="message-presence-overflow" aria-hidden="true">+{overflow}</span>
        ) : null}
      </span>
    </Tooltip>
  )
}

export function SessionPresenceBar({
  viewers,
  currentUserId,
  selfViewerKey,
  alwaysShowSelf = false,
  selfFallbackViewer,
  visitorNicknameEditor,
  shareFocus = true,
  onShareFocusChange,
  describeFocus,
  onJumpToSequence,
}: {
  viewers: readonly PresenceViewer[]
  currentUserId?: string
  selfViewerKey?: string
  alwaysShowSelf?: boolean
  selfFallbackViewer?: PresenceViewer
  visitorNicknameEditor?: {
    name: string
    onSave: (nextName: string) => void
  }
  shareFocus?: boolean
  onShareFocusChange?: (next: boolean) => void
  describeFocus?: (focusSequence: number) => string
  onJumpToSequence?: (focusSequence: number) => void
}) {
  const [open, setOpen] = useState(false)
  const [editingNickname, setEditingNickname] = useState(false)
  const [nicknameDraft, setNicknameDraft] = useState(visitorNicknameEditor?.name ?? '')
  const popoverId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)

  const effectiveViewers = useMemo<PresenceViewer[]>(() => {
    if (!alwaysShowSelf) return [...viewers]
    const hasSelf = viewers.some((viewer) => isSelfViewer(viewer, currentUserId, selfViewerKey))
    if (!hasSelf) {
      return selfFallbackViewer ? [selfFallbackViewer, ...viewers] : [...viewers]
    }
    if (!selfFallbackViewer) return [...viewers]
    return viewers.map((viewer) =>
      isSelfViewer(viewer, currentUserId, selfViewerKey)
        ? {
            ...viewer,
            name: selfFallbackViewer.name || viewer.name,
            avatar: selfFallbackViewer.avatar ?? viewer.avatar,
            isAnonymous: selfFallbackViewer.isAnonymous,
          }
        : viewer,
    )
  }, [alwaysShowSelf, viewers, currentUserId, selfViewerKey, selfFallbackViewer])

  const hasOtherViewers = effectiveViewers.some((viewer) => !isSelfViewer(viewer, currentUserId, selfViewerKey))
  const shouldRender = alwaysShowSelf ? effectiveViewers.length > 0 : hasOtherViewers

  useEffect(() => {
    if (!shouldRender && open) {
      setOpen(false)
      setEditingNickname(false)
    }
  }, [shouldRender, open])

  const { host, position, prepareHost } = useFloatingPosition({
    open: open && shouldRender,
    triggerRef,
    popupRef,
    wrapperRef,
    align: 'end',
    preferredSide: 'below',
    onClose: (restoreFocus) => {
      setOpen(false)
      setEditingNickname(false)
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
    },
  })

  if (!shouldRender) return null

  const visible = effectiveViewers.slice(0, MAX_VISIBLE_AVATARS)
  const overflow = effectiveViewers.length - visible.length

  function toggle() {
    if (!open) prepareHost()
    setOpen((current) => {
      if (current) setEditingNickname(false)
      return !current
    })
  }

  return (
    <div ref={wrapperRef} className="session-presence">
      <Tooltip content={`当前在线查看 ${effectiveViewers.length} 人，点击查看列表`} disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          className={`session-presence-trigger${open ? ' is-open' : ''}`}
          aria-label={`在线查看 ${effectiveViewers.length} 人`}
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              event.preventDefault()
              event.stopPropagation()
              setOpen(false)
              setEditingNickname(false)
            }
          }}
        >
          <span className="session-presence-stack">
            {visible.map((viewer) => (
              <ViewerAvatarBubble
                key={viewer.key}
                viewer={viewer}
                size={26}
                className="session-presence-avatar"
              />
            ))}
            {overflow > 0 ? (
              <span className="session-presence-overflow" aria-hidden="true">+{overflow}</span>
            ) : null}
          </span>
        </button>
      </Tooltip>
      {open && host ? createPortal(
        <div
          ref={popupRef}
          id={popoverId}
          role="dialog"
          aria-label="在线查看者列表"
          className="session-presence-popover"
          data-placement={position?.side}
          style={{
            position: 'fixed',
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            maxWidth: Math.min(position?.maxWidth ?? 320, 320),
            maxHeight: position?.maxHeight ?? 'calc(100dvh - 16px)',
            visibility: position ? 'visible' : 'hidden',
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setOpen(false)
              setEditingNickname(false)
              triggerRef.current?.focus({ preventScroll: true })
            }
          }}
        >
          <div className="session-presence-popover-head">
            <span className="session-presence-popover-title">正在查看 {effectiveViewers.length} 人</span>
            {onShareFocusChange ? (
              <SwitchControl
                className="session-presence-head-toggle"
                checked={shareFocus}
                onChange={(event) => onShareFocusChange(event.target.checked)}
              >
                展示位置
              </SwitchControl>
            ) : null}
          </div>
          <ul className="session-presence-list">
            {effectiveViewers.map((viewer) => {
              const isMe = isSelfViewer(viewer, currentUserId, selfViewerKey)
              const roleClass = viewer.role === 'owner'
                ? 'is-owner'
                : viewer.role === 'write'
                  ? 'is-write'
                  : ''
              const focusSeq = viewer.focusSequence && viewer.focusSequence > 0 ? viewer.focusSequence : undefined
              const focusText = focusSeq
                ? (describeFocus ? describeFocus(focusSeq) : `正在看 #${focusSeq}`)
                : undefined
              const canJump = Boolean(!isMe && focusSeq && onJumpToSequence)
              const canEditSelfNickname = Boolean(isMe && visitorNicknameEditor)
              const content = (
                <>
                  <ViewerAvatarBubble
                    viewer={viewer}
                    size={24}
                    className="session-presence-item-avatar"
                  />
                  <span className="session-presence-item-text">
                    <span className="session-presence-item-name">
                      {viewer.name}{isMe ? '（我）' : ''}
                    </span>
                    {focusText ? (
                      <span className="session-presence-item-focus">{focusText}</span>
                    ) : null}
                  </span>
                  <span className={`session-presence-role-tag ${roleClass}`.trim()}>
                    {presenceRoleLabel(viewer)}
                  </span>
                  {canEditSelfNickname && !editingNickname ? (
                    <Tooltip content="点击修改你的访客显示昵称">
                      <button
                        type="button"
                        className="session-presence-inline-edit-btn"
                        aria-label={`修改访客昵称，当前为 ${visitorNicknameEditor!.name}`}
                        onClick={() => {
                          setNicknameDraft(visitorNicknameEditor!.name)
                          setEditingNickname(true)
                        }}
                      >
                        <Edit3 size={12} aria-hidden="true" />
                      </button>
                    </Tooltip>
                  ) : null}
                  {canJump ? (
                    <LocateFixed size={13} className="session-presence-jump-icon" aria-hidden="true" />
                  ) : null}
                </>
              )
              return (
                <li className="session-presence-item" key={viewer.key}>
                  {canJump ? (
                    <Tooltip content="点击跳转到 TA 当前查看的位置">
                      <button
                        type="button"
                        className="session-presence-item-btn"
                        aria-label={`跳转到 ${viewer.name} 当前查看的位置：${focusText}`}
                        onClick={() => {
                          setOpen(false)
                          onJumpToSequence!(focusSeq!)
                        }}
                      >
                        {content}
                      </button>
                    </Tooltip>
                  ) : (
                    <div className="session-presence-item-static">
                      {content}
                    </div>
                  )}
                  {canEditSelfNickname && editingNickname ? (
                    <div className="session-presence-nickname-editor">
                      <form
                        className="public-share-visitor-form"
                        onSubmit={(event) => {
                          event.preventDefault()
                          visitorNicknameEditor!.onSave(nicknameDraft)
                          setEditingNickname(false)
                        }}
                      >
                        <input
                          aria-label="访客显示昵称"
                          value={nicknameDraft}
                          maxLength={48}
                          autoFocus
                          onChange={(event) => setNicknameDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.preventDefault()
                              event.stopPropagation()
                              setEditingNickname(false)
                              setNicknameDraft(visitorNicknameEditor!.name)
                            }
                          }}
                        />
                        <Button type="submit" variant="primary" size="sm" aria-label="保存昵称">
                          <Check size={13} />
                        </Button>
                        <Button
                          variant="quiet"
                          size="sm"
                          aria-label="取消修改昵称"
                          onClick={() => {
                            setEditingNickname(false)
                            setNicknameDraft(visitorNicknameEditor!.name)
                          }}
                        >
                          <X size={13} />
                        </Button>
                      </form>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>,
        host,
      ) : null}
    </div>
  )
}

export function useSessionPresence({
  api,
  sessionId,
  enabled,
  currentUserId,
  focusSequence = 0,
  shareFocus = true,
}: {
  api: PlatformApi | null
  sessionId: string | null
  enabled: boolean
  currentUserId?: string
  focusSequence?: number
  shareFocus?: boolean
}): PresenceViewer[] {
  const [state, setState] = useState<{ sessionId: string; viewers: PresenceViewer[] }>({ sessionId: '', viewers: [] })
  const tabIdRef = useRef<string | null>(null)
  const effectiveFocus = shareFocus ? focusSequence : 0
  const effectiveFocusRef = useRef(effectiveFocus)
  effectiveFocusRef.current = effectiveFocus

  const currentViewers = enabled && sessionId && state.sessionId === sessionId ? state.viewers : []
  const hasOtherViewers = currentViewers.some((viewer) => !isSelfViewer(viewer, currentUserId))
  const hasOtherViewersRef = useRef(hasOtherViewers)
  hasOtherViewersRef.current = hasOtherViewers

  const pingRef = useRef<((overrideFocus?: number, urgent?: boolean) => void) | null>(null)
  const lastSentFocusRef = useRef<number | null>(null)
  const prevShareFocusRef = useRef(shareFocus)

  useEffect(() => {
    if (!api || !sessionId || !enabled) {
      pingRef.current = null
      lastSentFocusRef.current = null
      return
    }
    const tabId = tabIdRef.current ?? (tabIdRef.current = getStableTabId())
    const controller = new AbortController()
    let active = true
    let inFlight = false
    let pendingUrgentFocus: number | null = null

    const ping = (overrideFocus?: number, urgent = false) => {
      if (!active || (!urgent && document.visibilityState === 'hidden')) return
      const seq = overrideFocus ?? effectiveFocusRef.current
      if (inFlight) {
        if (urgent) pendingUrgentFocus = seq
        return
      }
      inFlight = true
      lastSentFocusRef.current = seq
      void api.sessionPresence(sessionId, { tabId, focusSequence: seq }, controller.signal)
        .then((res) => {
          if (active && !controller.signal.aborted) {
            setState({ sessionId, viewers: res.viewers })
          }
        })
        .catch(() => {
          // Presence polling is non-blocking; retain last known viewers on transient errors.
        })
        .finally(() => {
          inFlight = false
          if (active && pendingUrgentFocus !== null) {
            const nextSeq = pendingUrgentFocus
            pendingUrgentFocus = null
            ping(nextSeq, true)
          }
        })
    }

    pingRef.current = ping
    ping()
    const timer = window.setInterval(() => ping(), PRESENCE_POLL_MS)
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') ping()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      active = false
      pingRef.current = null
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      void api.sessionPresence(sessionId, { tabId, leave: true }).catch(() => {})
    }
  }, [api, sessionId, enabled])

  // Immediately clear or publish reading position when the user toggles the switch.
  useEffect(() => {
    const prev = prevShareFocusRef.current
    prevShareFocusRef.current = shareFocus
    if (prev === shareFocus || !enabled || !sessionId) return
    if (!shareFocus) {
      pingRef.current?.(0, true)
    } else if (hasOtherViewersRef.current && focusSequence > 0) {
      pingRef.current?.(focusSequence, true)
    }
  }, [shareFocus, enabled, sessionId, focusSequence])

  // Throttled focus reporting on scroll ONLY when other viewers are online and sharing is enabled.
  useEffect(() => {
    if (!enabled || !sessionId || !shareFocus || !hasOtherViewers || focusSequence <= 0) return
    if (lastSentFocusRef.current === focusSequence) return
    const timer = window.setTimeout(() => {
      if (hasOtherViewersRef.current && effectiveFocusRef.current > 0) {
        pingRef.current?.(effectiveFocusRef.current)
      }
    }, FOCUS_THROTTLE_MS)
    return () => window.clearTimeout(timer)
  }, [enabled, sessionId, shareFocus, hasOtherViewers, focusSequence])

  return currentViewers
}
