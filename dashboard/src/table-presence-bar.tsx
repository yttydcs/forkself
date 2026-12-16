import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Edit3, LocateFixed, UserRound, X } from 'lucide-react'
import type { TablePresenceViewer } from './table-contract'
import type { User } from './types'
import { SwitchControl } from './form-controls'
import { UserAvatar, isSafeAvatarUrl } from './user-avatar'
import { Button, Tooltip, useFloatingPosition } from './ui'
import './session-sharing.css'

const MAX_VISIBLE_AVATARS = 6
const SHARE_TABLE_FOCUS_KEY = 'aibuilder.table.shareFocus'

const shareTableFocusListeners = new Set<() => void>()

function readShareTableFocus(): boolean {
  try {
    const saved = window.localStorage.getItem(SHARE_TABLE_FOCUS_KEY)
    return saved === null ? true : saved !== '0'
  } catch {
    return true
  }
}

export function setShareTableFocus(next: boolean): void {
  try {
    window.localStorage.setItem(SHARE_TABLE_FOCUS_KEY, next ? '1' : '0')
  } catch {
    // Ignore storage failures.
  }
  for (const listener of shareTableFocusListeners) listener()
}

export function useShareTableFocus(): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(readShareTableFocus)
  useEffect(() => {
    const sync = () => setEnabled(readShareTableFocus())
    shareTableFocusListeners.add(sync)
    const onStorage = (event: StorageEvent) => {
      if (event.key === SHARE_TABLE_FOCUS_KEY) sync()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      shareTableFocusListeners.delete(sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return [enabled, setShareTableFocus]
}

function viewerInitial(name: string): string {
  const trimmed = name.trim()
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : '?'
}

function viewerColor(key: string): string {
  const palette = ['#2563eb', '#0d9488', '#7c3aed', '#d97706', '#db2777', '#059669', '#4f46e5', '#0284c7']
  let hash = 0
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0
  }
  return palette[Math.abs(hash) % palette.length]
}

function TablePresenceAvatar({
  viewer,
  isSelf,
  selfUser,
  size = 24,
  className = 'session-presence-avatar',
}: {
  viewer: TablePresenceViewer
  isSelf: boolean
  selfUser?: User
  size?: number
  className?: string
}) {
  if (isSelf && selfUser) {
    if (isSafeAvatarUrl(selfUser.avatar)) {
      return (
        <span className={className} aria-hidden="true">
          <UserAvatar user={selfUser} size={size} iconSize={Math.round(size * 0.55)} />
        </span>
      )
    }
    return (
      <span className={className} aria-hidden="true">
        <span>{viewerInitial(selfUser.name || viewer.name)}</span>
      </span>
    )
  }

  const isAnon = viewer.id.startsWith('public:')
  const peerHue = viewerColor(viewer.id)
  if (isAnon) {
    return (
      <span
        className={`${className} is-anonymous`}
        style={{
          width: size,
          height: size,
          boxShadow: `inset 0 0 0 1.5px ${peerHue}`,
          color: peerHue,
        }}
        aria-hidden="true"
      >
        <UserRound size={Math.round(size * 0.54)} strokeWidth={1.85} />
      </span>
    )
  }

  return (
    <span
      className={className}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.44)),
        background: viewerColor(viewer.id),
        color: '#fff',
      }}
      aria-hidden="true"
    >
      <span>{viewerInitial(viewer.name)}</span>
    </span>
  )
}

export function TablePresenceBar({
  viewers,
  selfViewerId,
  alwaysShowSelf = false,
  selfUser,
  selfFallbackViewer,
  selfRoleLabel,
  showFocusToggle = true,
  visitorNicknameEditor,
  shareFocus,
  onShareFocusChange,
  rowLabelForId,
  colLabelForId,
  onJumpToRow,
  onJumpToRowIndex,
}: {
  viewers: readonly TablePresenceViewer[]
  selfViewerId?: string
  alwaysShowSelf?: boolean
  selfUser?: User
  selfFallbackViewer?: TablePresenceViewer
  selfRoleLabel?: string
  showFocusToggle?: boolean
  visitorNicknameEditor?: {
    name: string
    onSave: (nextName: string) => void
  }
  shareFocus: boolean
  onShareFocusChange: (next: boolean) => void
  rowLabelForId?: (rowId: string) => string | undefined
  colLabelForId?: (colId: string) => string | undefined
  onJumpToRow?: (rowId: string) => void
  onJumpToRowIndex?: (rowIndex: number) => void
}) {
  const [open, setOpen] = useState(false)
  const [editingNickname, setEditingNickname] = useState(false)
  const [nicknameDraft, setNicknameDraft] = useState(visitorNicknameEditor?.name ?? '')
  const popoverId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)

  const ordered = useMemo<TablePresenceViewer[]>(() => {
    let base = [...viewers]
    if (alwaysShowSelf && selfViewerId) {
      const hasSelf = base.some((viewer) => viewer.id === selfViewerId)
      if (!hasSelf && selfFallbackViewer) {
        base = [selfFallbackViewer, ...base]
      } else if (hasSelf && selfFallbackViewer) {
        base = base.map((viewer) =>
          viewer.id === selfViewerId
            ? { ...viewer, name: selfFallbackViewer.name || viewer.name }
            : viewer,
        )
      }
    }
    return base.sort((a, b) => {
      const aSelf = selfViewerId && a.id === selfViewerId ? 1 : 0
      const bSelf = selfViewerId && b.id === selfViewerId ? 1 : 0
      if (aSelf !== bSelf) return aSelf - bSelf
      return a.name.localeCompare(b.name, 'zh-CN')
    })
  }, [viewers, selfViewerId, alwaysShowSelf, selfFallbackViewer])

  const hasOtherViewers = useMemo(
    () => ordered.some((viewer) => !selfViewerId || viewer.id !== selfViewerId),
    [ordered, selfViewerId],
  )
  const shouldRender = alwaysShowSelf ? ordered.length > 0 : hasOtherViewers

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

  const stackCandidates = alwaysShowSelf
    ? ordered
    : ordered.filter((viewer) => !selfViewerId || viewer.id !== selfViewerId)
  const visible = stackCandidates.slice(0, MAX_VISIBLE_AVATARS)
  const overflow = stackCandidates.length - visible.length
  const totalCount = ordered.length

  function toggle() {
    if (!open) prepareHost()
    setOpen((current) => {
      if (current) setEditingNickname(false)
      return !current
    })
  }

  return (
    <div ref={wrapperRef} className="session-presence">
      <Tooltip content={`当前在线查看 ${totalCount} 人，点击查看列表`} disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          className={`session-presence-trigger${open ? ' is-open' : ''}`}
          aria-label={`在线协作者（${totalCount} 人）`}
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
              <TablePresenceAvatar
                key={viewer.id}
                viewer={viewer}
                isSelf={Boolean(selfViewerId && viewer.id === selfViewerId)}
                selfUser={selfUser}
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
          className="session-presence-popover"
          role="dialog"
          aria-label="在线协作者列表"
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
            <span className="session-presence-popover-title">正在查看 {totalCount} 人</span>
            {showFocusToggle ? (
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
            {ordered.map((viewer) => {
              const isSelf = Boolean(selfViewerId && viewer.id === selfViewerId)
              const rowLabel = viewer.focusRowId ? (rowLabelForId?.(viewer.focusRowId) || viewer.focusRowId) : undefined
              const colLabel = viewer.focusColId ? colLabelForId?.(viewer.focusColId) : undefined
              const targetSummary = rowLabel ? (colLabel ? `${rowLabel} · ${colLabel}` : rowLabel) : undefined
              const focusText = targetSummary
                ? viewer.editing
                  ? `正在编辑：${targetSummary}`
                  : `正在查看：${targetSummary}`
                : viewer.viewportFirstRow !== undefined
                  ? `正在浏览：第 ${(viewer.viewportFirstRow + 1).toLocaleString('zh-CN')} 行附近`
                  : '正在浏览表格'
              const canJumpByRowId = Boolean(!isSelf && viewer.focusRowId && onJumpToRow)
              const canJumpByIndex = Boolean(!isSelf && !viewer.focusRowId && viewer.viewportFirstRow !== undefined && onJumpToRowIndex)
              const canJump = canJumpByRowId || canJumpByIndex
              const canEditSelfNickname = Boolean(isSelf && visitorNicknameEditor)
              const roleTag = isSelf && selfRoleLabel
                ? selfRoleLabel
                : viewer.id.startsWith('public:')
                  ? (isSelf && selfUser
                      ? '已登录'
                      : viewer.permission === 'write'
                        ? '访客 · 可写'
                        : '访客')
                  : viewer.permission === 'write'
                    ? '协同可写'
                    : '协作者'

              const content = (
                <>
                  <TablePresenceAvatar
                    viewer={viewer}
                    isSelf={isSelf}
                    selfUser={selfUser}
                    size={24}
                    className="session-presence-item-avatar"
                  />
                  <span className="session-presence-item-text">
                    <span className="session-presence-item-name">
                      {viewer.name}
                      {isSelf ? '（我）' : ''}
                    </span>
                    <span className="session-presence-item-focus">{focusText}</span>
                  </span>
                  <span className="session-presence-role-tag">{roleTag}</span>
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
                <li className="session-presence-item" key={viewer.id}>
                  {canJump ? (
                    <Tooltip content="定位到协作者所在行">
                      <button
                        type="button"
                        className="session-presence-item-btn"
                        aria-label={`定位到 ${viewer.name} 正在查看的行`}
                        onClick={() => {
                          setOpen(false)
                          if (viewer.focusRowId && onJumpToRow) {
                            onJumpToRow(viewer.focusRowId)
                          } else if (viewer.viewportFirstRow !== undefined && onJumpToRowIndex) {
                            onJumpToRowIndex(viewer.viewportFirstRow)
                          }
                        }}
                      >
                        {content}
                      </button>
                    </Tooltip>
                  ) : (
                    <div className="session-presence-item-static">{content}</div>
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
