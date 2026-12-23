import { Children, cloneElement, Fragment, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, FocusEvent, KeyboardEvent, MouseEvent, PointerEvent, ReactElement, ReactNode, Ref, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, MoreHorizontal, X } from 'lucide-react'
import type { SessionStatus } from './types'

export function Button({ children, className = '', variant = 'default', size = 'default', title, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'quiet' | 'danger'; size?: 'default' | 'sm' }) {
  const classes = `button button-${variant}${size === 'sm' ? ' button-sm' : ''}${className ? ` ${className}` : ''}`
  const button = <button className={classes} type="button" {...props}>{children}</button>
  return title ? <Tooltip content={title}>{button}</Tooltip> : button
}

export type SegmentedOption<T extends string> = {
  value: T
  label: ReactNode
  ariaLabel?: string
  disabled?: boolean
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = 'default',
  inline = true,
  className = '',
}: {
  value: T
  options: readonly SegmentedOption<T>[]
  onChange: (next: T) => void
  ariaLabel: string
  size?: 'default' | 'sm'
  inline?: boolean
  className?: string
}) {
  const classes = [
    'segment-control',
    inline ? 'is-inline' : '',
    size === 'sm' ? 'is-sm' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div className={classes} role="group" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            className={active ? 'is-active' : undefined}
            aria-label={opt.ariaLabel}
            aria-pressed={active}
            disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export function Modal({ title, children, close, wide = false, dismissOnBackdrop = false, preventClose = false, className = '' }: { title: string; children: ReactNode; close: () => void; wide?: boolean; dismissOnBackdrop?: boolean; preventClose?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  // Capture before React mounts autoFocus children or the native dialog moves focus.
  const [opener] = useState(() => document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    const available = (element: HTMLElement) => !element.matches(':disabled, [hidden], [inert], input[type="hidden"]') && !element.closest('[hidden], [inert]')
    const requested = [...dialog.querySelectorAll<HTMLElement>('[data-modal-autofocus], [autofocus]')].find(available)
    const field = [...dialog.querySelectorAll<HTMLElement>('form input, form select, form textarea')].find(available)
    const initial = requested ?? field
    initial?.focus({ preventScroll: true })
    return () => {
      dialog.close()
      queueMicrotask(() => {
        if (!opener?.isConnected || dialog.isConnected && dialog.open) return
        const anotherDialog = [...document.querySelectorAll('dialog[open]')].some((candidate) => candidate !== dialog && !candidate.contains(opener))
        const current = document.activeElement
        if (anotherDialog || current instanceof HTMLElement && current !== document.body && current !== opener && current.isConnected && !dialog.contains(current)) return
        opener.focus({ preventScroll: true })
      })
    }
  }, [opener])
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`dialog ${wide ? 'dialog-wide' : ''} ${className}`.trim()}
      onCancel={(event) => {
        event.preventDefault()
        if (!preventClose) close()
      }}
      onClick={(event) => {
        if (dismissOnBackdrop && !preventClose && event.target === event.currentTarget) close()
      }}
    >
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <Button variant="quiet" aria-label="关闭窗口" disabled={preventClose} onClick={() => { if (!preventClose) close() }}><X size={18} /></Button>
      </div>
      {markAutofocus(children)}
    </dialog>
  )
}

function markAutofocus(children: ReactNode): ReactNode {
  if (!Array.isArray(children)) {
    if (!isValidElement<{ children?: ReactNode; autoFocus?: boolean; 'data-modal-autofocus'?: boolean }>(children)) {
      return children
    }
    return cloneElement(children, {
      ...(typeof children.type === 'string' && children.props.autoFocus ? { 'data-modal-autofocus': true } : {}),
      ...(children.props.children !== undefined ? { children: markAutofocus(children.props.children) } : {}),
    })
  }
  return Children.map(children, (child) => markAutofocus(child))
}

export type NoticeTone = 'warning' | 'error' | 'info' | 'success'

export function Notice({ children, tone = 'warning', className = '' }: { children: ReactNode; tone?: NoticeTone; className?: string }) {
  return (
    <div
      role={tone === 'info' || tone === 'success' ? 'status' : 'alert'}
      className={`notice notice-${tone}${className ? ` ${className}` : ''}`}
    >
      {children}
    </div>
  )
}

export function ConfirmDialog({
  open = true,
  title,
  description,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  variant = 'danger',
  busy = false,
  busyLabel = '正在处理…',
  disabled = false,
  error = null,
  className = '',
  onCancel,
  onConfirm,
}: {
  open?: boolean
  title: string
  description?: ReactNode
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  variant?: 'danger' | 'primary'
  busy?: boolean
  busyLabel?: string
  disabled?: boolean
  error?: string | null
  className?: string
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}) {
  if (!open) return null
  return (
    <Modal title={title} close={onCancel} preventClose={busy} className={className}>
      <div className="dialog-body">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {description ? <p>{description}</p> : null}
        {children}
        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onCancel}>{cancelLabel}</Button>
          <Button variant={variant} disabled={busy || disabled} onClick={() => void onConfirm()}>
            {busy ? busyLabel : confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function DiscardConfirmDialog({
  open = true,
  title = '放弃未保存的修改？',
  description = '当前修改尚未保存，离开后将丢失这些内容。',
  cancelLabel = '继续编辑',
  confirmLabel = '放弃修改',
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: {
  open?: boolean
  title?: string
  description?: ReactNode
  cancelLabel?: string
  confirmLabel?: string
  busy?: boolean
  error?: string | null
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}) {
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={description}
      cancelLabel={cancelLabel}
      confirmLabel={confirmLabel}
      variant="danger"
      busy={busy}
      error={error}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

export type FloatingPosition = {
  left: number
  top: number
  maxWidth: number
  maxHeight: number
  minWidth?: number
  side: 'above' | 'below' | 'left' | 'right'
}

export function useFloatingPosition({
  open,
  triggerRef,
  popupRef,
  extraPopupRef,
  wrapperRef,
  align = 'start',
  preferredSide = 'below',
  matchTriggerWidth = false,
  onClose,
}: {
  open: boolean
  triggerRef: RefObject<HTMLElement | null>
  popupRef: RefObject<HTMLElement | null>
  extraPopupRef?: RefObject<HTMLElement | null>
  wrapperRef?: RefObject<HTMLElement | null>
  align?: 'start' | 'center' | 'end'
  preferredSide?: 'above' | 'below' | 'left' | 'right'
  matchTriggerWidth?: boolean
  onClose: (restoreFocus: boolean) => void
}) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [position, setPosition] = useState<FloatingPosition | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  const prepareHost = useCallback(() => {
    const nextHost = triggerRef.current?.closest('dialog') ?? document.body
    setHost((current) => {
      if (current !== nextHost || !open) setPosition(null)
      return nextHost
    })
  }, [open, triggerRef])

  useLayoutEffect(() => {
    if (!open || !host) return
    const popup = popupRef.current
    const trigger = triggerRef.current
    if (!popup || !trigger) return

    function measure() {
      const anchor = trigger!.getBoundingClientRect()
      const rect = popup!.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const edge = 8
      const gap = 4
      const maxViewportWidth = Math.max(1, viewportWidth - edge * 2)
      const minWidth = matchTriggerWidth ? Math.min(anchor.width, maxViewportWidth) : undefined
      let side: FloatingPosition['side']
      let maxWidth: number
      let maxHeight: number
      let left: number
      let top: number
      if (preferredSide === 'left' || preferredSide === 'right') {
        const right = viewportLeft + viewportWidth - edge - anchor.right - gap
        const leftSpace = anchor.left - viewportLeft - edge - gap
        side = preferredSide === 'right'
          ? (rect.width > right && leftSpace > right ? 'left' : 'right')
          : (rect.width > leftSpace && right > leftSpace ? 'right' : 'left')
        maxWidth = Math.max(1, Math.min(maxViewportWidth, side === 'left' ? leftSpace : right))
        const width = Math.min(Math.max(rect.width, minWidth ?? 0), maxWidth)
        maxHeight = Math.max(1, viewportHeight - edge * 2)
        const height = Math.min(rect.height, maxHeight)
        const desiredLeft = side === 'left' ? anchor.left - gap - width : anchor.right + gap
        left = Math.max(viewportLeft + edge, Math.min(desiredLeft, viewportLeft + viewportWidth - edge - width))
        const desiredTop = align === 'center'
          ? anchor.top + (anchor.height - height) / 2
          : align === 'start' ? anchor.top : anchor.bottom - height
        top = Math.max(viewportTop + edge, Math.min(desiredTop, viewportTop + viewportHeight - edge - height))
      } else {
        maxWidth = maxViewportWidth
        const width = Math.min(Math.max(rect.width, minWidth ?? 0), maxWidth)
        const below = viewportTop + viewportHeight - edge - anchor.bottom - gap
        const above = anchor.top - viewportTop - edge - gap
        side = preferredSide === 'above'
          ? (rect.height > above && below > above ? 'below' : 'above')
          : (rect.height > below && above > below ? 'above' : 'below')
        maxHeight = Math.max(1, Math.min(viewportHeight - edge * 2, side === 'above' ? above : below))
        const height = Math.min(rect.height, maxHeight)
        const desiredLeft = align === 'center'
          ? anchor.left + (anchor.width - width) / 2
          : align === 'start' ? anchor.left : anchor.right - width
        left = Math.max(viewportLeft + edge, Math.min(desiredLeft, viewportLeft + viewportWidth - edge - width))
        const desiredTop = side === 'above' ? anchor.top - gap - height : anchor.bottom + gap
        top = Math.max(viewportTop + edge, Math.min(desiredTop, viewportTop + viewportHeight - edge - height))
      }
      const next: FloatingPosition = { left, top, maxWidth, maxHeight, ...(minWidth !== undefined ? { minWidth } : {}), side }
      setPosition((current) =>
        current &&
        current.left === next.left &&
        current.top === next.top &&
        current.maxWidth === next.maxWidth &&
        current.maxHeight === next.maxHeight &&
        current.minWidth === next.minWidth &&
        current.side === next.side
          ? current
          : next,
      )
    }

    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(popup)
    return () => observer?.disconnect()
  }, [open, host, align, preferredSide, matchTriggerWidth, popupRef, triggerRef])

  useEffect(() => {
    if (!open || !host || !position) return
    const handleOutside = (event: Event) => {
      const target = event.target as Node | null
      const inWrapper = wrapperRef?.current?.contains(target) ?? false
      const inTrigger = triggerRef.current?.contains(target) ?? false
      const inPopup = popupRef.current?.contains(target) ?? false
      const inExtraPopup = extraPopupRef?.current?.contains(target) ?? false
      if (!inWrapper && !inTrigger && !inPopup && !inExtraPopup) onCloseRef.current(false)
    }
    const handleViewportChange = (event: Event) => {
      if (
        event.type === 'scroll' &&
        event.target instanceof Node &&
        (popupRef.current?.contains(event.target) || extraPopupRef?.current?.contains(event.target) || !event.target.contains(triggerRef.current))
      ) {
        return
      }
      const hadFocus = Boolean(popupRef.current?.contains(document.activeElement) || extraPopupRef?.current?.contains(document.activeElement))
      onCloseRef.current(hadFocus)
    }
    const suspend = () => onCloseRef.current(false)
    document.addEventListener('pointerdown', handleOutside, true)
    document.addEventListener('mousedown', handleOutside, true)
    window.addEventListener('scroll', handleViewportChange, true)
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('aibuilder:account-suspended', suspend)
    window.visualViewport?.addEventListener('resize', handleViewportChange)
    window.visualViewport?.addEventListener('scroll', handleViewportChange)
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true)
      document.removeEventListener('mousedown', handleOutside, true)
      window.removeEventListener('scroll', handleViewportChange, true)
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('aibuilder:account-suspended', suspend)
      window.visualViewport?.removeEventListener('resize', handleViewportChange)
      window.visualViewport?.removeEventListener('scroll', handleViewportChange)
    }
  }, [open, host, position, popupRef, extraPopupRef, triggerRef, wrapperRef])

  return { host, position, positioned: position !== null, prepareHost }
}

export type ActionMenuItem = {
  id: string
  label: string
  ariaLabel?: string
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
  dividerBefore?: boolean
  onSelect?: () => void
  children?: ActionMenuItem[]
}

export function ActionMenu({ label, title, items, icon, className = '', triggerClassName = '', align = 'end', showTooltip = true }: { label: string; title?: string; items: ActionMenuItem[]; icon?: ReactNode; className?: string; triggerClassName?: string; align?: 'end' | 'start'; showTooltip?: boolean }) {
  const [open, setOpen] = useState(false)
  const [openSubId, setOpenSubId] = useState<string | null>(null)
  const [subPosition, setSubPosition] = useState<{ left: number; top: number; maxWidth: number; maxHeight: number } | null>(null)
  const menuId = useId()
  const subMenuId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const subMenuRef = useRef<HTMLDivElement>(null)
  const pendingFocusRef = useRef<'first' | 'last'>('first')
  const pendingSubFocusRef = useRef(false)

  function closeAll(restoreFocus = false) {
    setOpenSubId(null)
    setSubPosition(null)
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  const { host, position, positioned, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef: menuRef,
    extraPopupRef: subMenuRef,
    wrapperRef,
    align,
    onClose: (restoreFocus) => {
      closeAll(restoreFocus)
    },
  })

  const activeSubParent = openSubId ? items.find((entry) => entry.id === openSubId && Boolean(entry.children?.length)) : undefined

  useLayoutEffect(() => {
    if (!open || !host || !activeSubParent) {
      setSubPosition(null)
      return
    }
    const parentEl = menuRef.current?.querySelector<HTMLElement>(`[data-menuitem-id="${activeSubParent.id}"]`)
    const subPopup = subMenuRef.current
    if (!parentEl || !subPopup) return

    function measureSub() {
      const parentRect = parentEl!.getBoundingClientRect()
      const menuRect = menuRef.current?.getBoundingClientRect() ?? parentRect
      const subRect = subPopup!.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const edge = 8
      const gap = 4
      const maxWidth = Math.max(1, viewportWidth - edge * 2)
      const width = Math.min(subRect.width || 168, maxWidth)
      const maxHeight = Math.max(1, viewportHeight - edge * 2)
      const height = Math.min(subRect.height || 140, maxHeight)
      const rightCandidate = menuRect.right + gap
      const leftCandidate = menuRect.left - gap - width
      const desiredLeft = rightCandidate + width <= viewportLeft + viewportWidth - edge || leftCandidate < viewportLeft + edge
        ? rightCandidate
        : leftCandidate
      const left = Math.max(viewportLeft + edge, Math.min(desiredLeft, viewportLeft + viewportWidth - edge - width))
      const top = Math.max(viewportTop + edge, Math.min(parentRect.top - 4, viewportTop + viewportHeight - edge - height))
      setSubPosition((current) =>
        current && current.left === left && current.top === top && current.maxWidth === maxWidth && current.maxHeight === maxHeight
          ? current
          : { left, top, maxWidth, maxHeight },
      )
    }

    measureSub()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measureSub)
    observer?.observe(subPopup)
    return () => observer?.disconnect()
  }, [open, host, activeSubParent, position])

  useEffect(() => {
    if (!open || !activeSubParent || !subPosition || !pendingSubFocusRef.current) return
    pendingSubFocusRef.current = false
    const subItems = [...(subMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    subItems[0]?.focus({ preventScroll: true })
  }, [open, activeSubParent, subPosition])

  function openMenu(target: 'first' | 'last') {
    pendingFocusRef.current = target
    setOpenSubId(null)
    setSubPosition(null)
    if (open) {
      const enabled = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
      focusItem(target === 'last' ? enabled.at(-1) : enabled[0])
      return
    }
    prepareHost()
    setOpen(true)
  }

  function focusItem(item?: HTMLButtonElement, container?: HTMLElement | null) {
    if (!item) return
    item.focus({ preventScroll: true })
    const menu = container ?? menuRef.current
    if (!menu) return
    const itemBounds = item.getBoundingClientRect()
    const menuBounds = menu.getBoundingClientRect()
    if (itemBounds.top < menuBounds.top) menu.scrollTop -= menuBounds.top - itemBounds.top
    else if (itemBounds.bottom > menuBounds.bottom) menu.scrollTop += itemBounds.bottom - menuBounds.bottom
  }

  useEffect(() => {
    if (!open || !host || !positioned) return
    const enabled = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    focusItem(pendingFocusRef.current === 'last' ? enabled.at(-1) : enabled[0])
  }, [open, host, positioned])

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openMenu(event.key === 'ArrowUp' ? 'last' : 'first')
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      closeAll(false)
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeAll(true)
      return
    }
    if (event.key === 'Tab') {
      closeAll(true)
      return
    }
    const enabled = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    if (!enabled.length) return
    const activeEl = document.activeElement as HTMLButtonElement
    const currentIndex = enabled.indexOf(activeEl)
    if (event.key === 'ArrowRight' && currentIndex >= 0) {
      const itemId = activeEl.dataset.menuitemId
      const matched = itemId ? items.find((entry) => entry.id === itemId) : undefined
      if (matched?.children?.length) {
        event.preventDefault()
        pendingSubFocusRef.current = true
        setOpenSubId(matched.id)
        return
      }
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpenSubId(null)
      focusItem(enabled[(currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length])
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setOpenSubId(null)
      focusItem(event.key === 'Home' ? enabled[0] : enabled.at(-1))
    }
  }

  function handleSubMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      const parentId = openSubId
      setOpenSubId(null)
      setSubPosition(null)
      if (parentId) {
        menuRef.current?.querySelector<HTMLButtonElement>(`[data-menuitem-id="${parentId}"]`)?.focus({ preventScroll: true })
      }
      return
    }
    if (event.key === 'Tab') {
      closeAll(true)
      return
    }
    const enabled = [...(subMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    if (!enabled.length) return
    const currentIndex = enabled.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusItem(enabled[(currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length], subMenuRef.current)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusItem(event.key === 'Home' ? enabled[0] : enabled.at(-1), subMenuRef.current)
    }
  }

  const triggerButton = (
    <button ref={triggerRef} type="button" className={`button button-quiet icon-button action-menu-trigger${triggerClassName ? ` ${triggerClassName}` : ''}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => open ? closeAll(false) : openMenu('first')} onKeyDown={handleTriggerKeyDown}>
      {icon ?? <MoreHorizontal size={15} />}
    </button>
  )

  return (
    <div ref={wrapperRef} className={`action-menu${className ? ` ${className}` : ''}`}>
      {showTooltip ? (
        <Tooltip content={title ?? label} disabled={open}>
          {triggerButton}
        </Tooltip>
      ) : triggerButton}
      {open && host ? createPortal(
        <>
          <div ref={menuRef} id={menuId} role="menu" aria-label={label} className={`action-menu-popover align-${align}`} data-placement={position?.side} style={{ position: 'fixed', left: position?.left ?? 0, top: position?.top ?? 0, right: 'auto', maxWidth: position?.maxWidth ?? 'calc(100vw - 16px)', maxHeight: position?.maxHeight ?? 'calc(100dvh - 16px)', visibility: position ? 'visible' : 'hidden' }} onKeyDown={handleMenuKeyDown}>
            {items.map((item) => {
              const hasSubmenu = Boolean(item.children?.length)
              const isSubOpen = hasSubmenu && openSubId === item.id
              return (
                <Fragment key={item.id}>
                  {item.dividerBefore ? <div role="separator" className="action-menu-divider" /> : null}
                  <button
                    type="button"
                    role="menuitem"
                    data-menuitem-id={item.id}
                    aria-label={item.ariaLabel}
                    aria-haspopup={hasSubmenu ? 'menu' : undefined}
                    aria-expanded={hasSubmenu ? isSubOpen : undefined}
                    aria-controls={isSubOpen ? subMenuId : undefined}
                    disabled={item.disabled}
                    className={`action-menu-item${item.danger ? ' action-menu-item-danger' : ''}${isSubOpen ? ' is-submenu-open' : ''}`}
                    onMouseEnter={() => {
                      if (item.disabled) return
                      if (hasSubmenu) {
                        pendingSubFocusRef.current = false
                        setOpenSubId(item.id)
                      } else if (openSubId !== null) {
                        setOpenSubId(null)
                      }
                    }}
                    onClick={() => {
                      if (hasSubmenu) {
                        if (isSubOpen) {
                          setOpenSubId(null)
                        } else {
                          pendingSubFocusRef.current = true
                          setOpenSubId(item.id)
                        }
                        return
                      }
                      closeAll(true)
                      item.onSelect?.()
                    }}
                  >
                    {item.icon ? <span className="action-menu-icon" aria-hidden="true">{item.icon}</span> : null}
                    <span>{item.label}</span>
                    {hasSubmenu ? <ChevronRight size={13} className="action-menu-submenu-caret" aria-hidden="true" /> : null}
                  </button>
                </Fragment>
              )
            })}
          </div>
          {activeSubParent?.children?.length ? (
            <div
              ref={subMenuRef}
              id={subMenuId}
              role="menu"
              aria-label={activeSubParent.label}
              className="action-menu-popover action-menu-subpopover"
              style={{
                position: 'fixed',
                left: subPosition?.left ?? 0,
                top: subPosition?.top ?? 0,
                right: 'auto',
                maxWidth: subPosition?.maxWidth ?? 'calc(100vw - 16px)',
                maxHeight: subPosition?.maxHeight ?? 'calc(100dvh - 16px)',
                visibility: subPosition ? 'visible' : 'hidden',
              }}
              onKeyDown={handleSubMenuKeyDown}
            >
              {activeSubParent.children.map((sub) => (
                <Fragment key={sub.id}>
                  {sub.dividerBefore ? <div role="separator" className="action-menu-divider" /> : null}
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={sub.ariaLabel}
                    disabled={sub.disabled}
                    className={`action-menu-item${sub.danger ? ' action-menu-item-danger' : ''}`}
                    onClick={() => {
                      closeAll(true)
                      sub.onSelect?.()
                    }}
                  >
                    {sub.icon ? <span className="action-menu-icon" aria-hidden="true">{sub.icon}</span> : null}
                    <span>{sub.label}</span>
                  </button>
                </Fragment>
              ))}
            </div>
          ) : null}
        </>,
        host,
      ) : null}
    </div>
  )
}

function clampContextMenuPosition(x: number, y: number, rect: DOMRect) {
  const viewport = window.visualViewport
  const viewportLeft = viewport?.offsetLeft ?? 0
  const viewportTop = viewport?.offsetTop ?? 0
  const viewportWidth = viewport?.width ?? window.innerWidth
  const viewportHeight = viewport?.height ?? window.innerHeight
  const edge = 8
  const maxWidth = Math.max(1, viewportWidth - edge * 2)
  const maxHeight = Math.max(1, viewportHeight - edge * 2)
  const width = Math.min(rect.width || 180, maxWidth)
  const height = Math.min(rect.height || 120, maxHeight)
  const fitsRight = x + width <= viewportLeft + viewportWidth - edge
  const fitsLeft = x - width >= viewportLeft + edge
  const desiredLeft = fitsRight || !fitsLeft ? x : x - width
  const left = Math.max(viewportLeft + edge, Math.min(desiredLeft, viewportLeft + viewportWidth - edge - width))
  const fitsBelow = y + height <= viewportTop + viewportHeight - edge
  const fitsAbove = y - height >= viewportTop + edge
  const desiredTop = fitsBelow || !fitsAbove ? y : y - height
  const top = Math.max(viewportTop + edge, Math.min(desiredTop, viewportTop + viewportHeight - edge - height))
  return { left, top, maxWidth, maxHeight }
}

function ContextMenuPortal({
  x,
  y,
  label,
  items,
  host,
  onClose,
}: {
  x: number
  y: number
  label: string
  items: ActionMenuItem[]
  host: HTMLElement
  onClose: () => void
}) {
  const menuId = useId()
  const subMenuId = useId()
  const menuRef = useRef<HTMLDivElement>(null)
  const subMenuRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  const pendingSubFocusRef = useRef(false)
  const [position, setPosition] = useState<{ left: number; top: number; maxWidth: number; maxHeight: number } | null>(null)
  const [openSubId, setOpenSubId] = useState<string | null>(null)
  const [subPosition, setSubPosition] = useState<{ left: number; top: number; maxWidth: number; maxHeight: number } | null>(null)

  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  const activeSubParent = openSubId ? items.find((entry) => entry.id === openSubId && Boolean(entry.children?.length)) : undefined

  useLayoutEffect(() => {
    const popup = menuRef.current
    if (!popup) return
    function measure() {
      const next = clampContextMenuPosition(x, y, popup!.getBoundingClientRect())
      setPosition((current) =>
        current && current.left === next.left && current.top === next.top && current.maxWidth === next.maxWidth && current.maxHeight === next.maxHeight
          ? current
          : next,
      )
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(popup)
    return () => observer?.disconnect()
  }, [x, y])

  useLayoutEffect(() => {
    if (!activeSubParent) {
      setSubPosition(null)
      return
    }
    const parentEl = menuRef.current?.querySelector<HTMLElement>(`[data-menuitem-id="${activeSubParent.id}"]`)
    const subPopup = subMenuRef.current
    if (!parentEl || !subPopup) return

    function measureSub() {
      const parentRect = parentEl!.getBoundingClientRect()
      const menuRect = menuRef.current?.getBoundingClientRect() ?? parentRect
      const subRect = subPopup!.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const edge = 8
      const gap = 4
      const maxWidth = Math.max(1, viewportWidth - edge * 2)
      const width = Math.min(subRect.width || 168, maxWidth)
      const maxHeight = Math.max(1, viewportHeight - edge * 2)
      const height = Math.min(subRect.height || 140, maxHeight)
      const rightCandidate = menuRect.right + gap
      const leftCandidate = menuRect.left - gap - width
      const desiredLeft = rightCandidate + width <= viewportLeft + viewportWidth - edge || leftCandidate < viewportLeft + edge
        ? rightCandidate
        : leftCandidate
      const left = Math.max(viewportLeft + edge, Math.min(desiredLeft, viewportLeft + viewportWidth - edge - width))
      const top = Math.max(viewportTop + edge, Math.min(parentRect.top - 4, viewportTop + viewportHeight - edge - height))
      setSubPosition((current) =>
        current && current.left === left && current.top === top && current.maxWidth === maxWidth && current.maxHeight === maxHeight
          ? current
          : { left, top, maxWidth, maxHeight },
      )
    }

    measureSub()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measureSub)
    observer?.observe(subPopup)
    return () => observer?.disconnect()
  }, [activeSubParent, position])

  const positioned = position !== null

  useEffect(() => {
    if (!positioned) return
    const enabled = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    enabled[0]?.focus({ preventScroll: true })
  }, [positioned])

  useEffect(() => {
    if (!activeSubParent || !subPosition || !pendingSubFocusRef.current) return
    pendingSubFocusRef.current = false
    const subItems = [...(subMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    subItems[0]?.focus({ preventScroll: true })
  }, [activeSubParent, subPosition])

  useEffect(() => {
    const handleOutside = (event: Event) => {
      const target = event.target as Node | null
      const inMenu = menuRef.current?.contains(target) ?? false
      const inSub = subMenuRef.current?.contains(target) ?? false
      if (!inMenu && !inSub) onCloseRef.current()
    }
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (subMenuRef.current?.contains(document.activeElement)) return
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    const handleScroll = (event: Event) => {
      if (
        event.target instanceof Node &&
        (menuRef.current?.contains(event.target) || subMenuRef.current?.contains(event.target))
      ) {
        return
      }
      onCloseRef.current()
    }
    const handleClose = () => onCloseRef.current()
    document.addEventListener('pointerdown', handleOutside, true)
    document.addEventListener('mousedown', handleOutside, true)
    document.addEventListener('keydown', handleKey, true)
    window.addEventListener('scroll', handleScroll, true)
    window.addEventListener('resize', handleClose)
    window.addEventListener('aibuilder:account-suspended', handleClose)
    window.visualViewport?.addEventListener('resize', handleClose)
    window.visualViewport?.addEventListener('scroll', handleClose)
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true)
      document.removeEventListener('mousedown', handleOutside, true)
      document.removeEventListener('keydown', handleKey, true)
      window.removeEventListener('scroll', handleScroll, true)
      window.removeEventListener('resize', handleClose)
      window.removeEventListener('aibuilder:account-suspended', handleClose)
      window.visualViewport?.removeEventListener('resize', handleClose)
      window.visualViewport?.removeEventListener('scroll', handleClose)
    }
  }, [])

  function focusItem(item?: HTMLButtonElement, container?: HTMLElement | null) {
    if (!item) return
    item.focus({ preventScroll: true })
    const menu = container ?? menuRef.current
    if (!menu) return
    const itemBounds = item.getBoundingClientRect()
    const menuBounds = menu.getBoundingClientRect()
    if (itemBounds.top < menuBounds.top) menu.scrollTop -= menuBounds.top - itemBounds.top
    else if (itemBounds.bottom > menuBounds.bottom) menu.scrollTop += itemBounds.bottom - menuBounds.bottom
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'Tab') {
      onClose()
      return
    }
    const enabled = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    if (!enabled.length) return
    const activeEl = document.activeElement as HTMLButtonElement
    const currentIndex = enabled.indexOf(activeEl)
    if (event.key === 'ArrowRight' && currentIndex >= 0) {
      const itemId = activeEl.dataset.menuitemId
      const matched = itemId ? items.find((entry) => entry.id === itemId) : undefined
      if (matched?.children?.length) {
        event.preventDefault()
        pendingSubFocusRef.current = true
        setOpenSubId(matched.id)
        return
      }
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpenSubId(null)
      focusItem(enabled[(currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length])
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setOpenSubId(null)
      focusItem(event.key === 'Home' ? enabled[0] : enabled.at(-1))
    }
  }

  function handleSubMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      const parentId = openSubId
      setOpenSubId(null)
      setSubPosition(null)
      if (parentId) {
        menuRef.current?.querySelector<HTMLButtonElement>(`[data-menuitem-id="${parentId}"]`)?.focus({ preventScroll: true })
      }
      return
    }
    if (event.key === 'Tab') {
      onClose()
      return
    }
    const enabled = [...(subMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    if (!enabled.length) return
    const currentIndex = enabled.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusItem(enabled[(currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length], subMenuRef.current)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusItem(event.key === 'Home' ? enabled[0] : enabled.at(-1), subMenuRef.current)
    }
  }

  return createPortal(
    <>
      <div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label={label}
        className="action-menu-popover context-menu-popover"
        style={{
          position: 'fixed',
          left: position?.left ?? x,
          top: position?.top ?? y,
          right: 'auto',
          maxWidth: position?.maxWidth ?? 'calc(100vw - 16px)',
          maxHeight: position?.maxHeight ?? 'calc(100dvh - 16px)',
          visibility: position ? 'visible' : 'hidden',
        }}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={handleMenuKeyDown}
      >
        {items.map((item) => {
          const hasSubmenu = Boolean(item.children?.length)
          const isSubOpen = hasSubmenu && openSubId === item.id
          return (
            <Fragment key={item.id}>
              {item.dividerBefore ? <div role="separator" className="action-menu-divider" /> : null}
              <button
                type="button"
                role="menuitem"
                data-menuitem-id={item.id}
                aria-label={item.ariaLabel}
                aria-haspopup={hasSubmenu ? 'menu' : undefined}
                aria-expanded={hasSubmenu ? isSubOpen : undefined}
                aria-controls={isSubOpen ? subMenuId : undefined}
                disabled={item.disabled}
                className={`action-menu-item${item.danger ? ' action-menu-item-danger' : ''}${isSubOpen ? ' is-submenu-open' : ''}`}
                onMouseEnter={() => {
                  if (item.disabled) return
                  if (hasSubmenu) {
                    pendingSubFocusRef.current = false
                    setOpenSubId(item.id)
                  } else if (openSubId !== null) {
                    setOpenSubId(null)
                  }
                }}
                onClick={() => {
                  if (hasSubmenu) {
                    if (isSubOpen) {
                      setOpenSubId(null)
                    } else {
                      pendingSubFocusRef.current = true
                      setOpenSubId(item.id)
                    }
                    return
                  }
                  onClose()
                  item.onSelect?.()
                }}
              >
                {item.icon ? <span className="action-menu-icon" aria-hidden="true">{item.icon}</span> : null}
                <span>{item.label}</span>
                {hasSubmenu ? <ChevronRight size={13} className="action-menu-submenu-caret" aria-hidden="true" /> : null}
              </button>
            </Fragment>
          )
        })}
      </div>
      {activeSubParent?.children?.length ? (
        <div
          ref={subMenuRef}
          id={subMenuId}
          role="menu"
          aria-label={activeSubParent.label}
          className="action-menu-popover action-menu-subpopover"
          style={{
            position: 'fixed',
            left: subPosition?.left ?? 0,
            top: subPosition?.top ?? 0,
            right: 'auto',
            maxWidth: subPosition?.maxWidth ?? 'calc(100vw - 16px)',
            maxHeight: subPosition?.maxHeight ?? 'calc(100dvh - 16px)',
            visibility: subPosition ? 'visible' : 'hidden',
          }}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={handleSubMenuKeyDown}
        >
          {activeSubParent.children.map((sub) => (
            <Fragment key={sub.id}>
              {sub.dividerBefore ? <div role="separator" className="action-menu-divider" /> : null}
              <button
                type="button"
                role="menuitem"
                aria-label={sub.ariaLabel}
                disabled={sub.disabled}
                className={`action-menu-item${sub.danger ? ' action-menu-item-danger' : ''}`}
                onClick={() => {
                  onClose()
                  sub.onSelect?.()
                }}
              >
                {sub.icon ? <span className="action-menu-icon" aria-hidden="true">{sub.icon}</span> : null}
                <span>{sub.label}</span>
              </button>
            </Fragment>
          ))}
        </div>
      ) : null}
    </>,
    host,
  )
}

export function ContextMenu({
  open,
  x,
  y,
  label,
  items,
  host,
  onClose,
}: {
  open: boolean
  x: number
  y: number
  label: string
  items: ActionMenuItem[]
  host?: HTMLElement | null
  onClose: () => void
}) {
  if (!open || items.length === 0) return null
  const resolvedHost = host ?? (typeof document !== 'undefined' ? document.body : null)
  if (!resolvedHost) return null
  return (
    <ContextMenuPortal
      key={`${label}:${x}:${y}`}
      x={x}
      y={y}
      label={label}
      items={items}
      host={resolvedHost}
      onClose={onClose}
    />
  )
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return
  if (typeof ref === 'function') ref(value)
  else (ref as { current: T | null }).current = value
}

export function Tooltip({
  content,
  children,
  side = 'above',
  align = 'center',
  disabled = false,
  onlyWhenTruncated = false,
}: {
  content?: ReactNode
  children: ReactElement<Record<string, unknown>>
  side?: 'above' | 'below' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  disabled?: boolean
  onlyWhenTruncated?: boolean
}) {
  const tooltipId = useId()
  const triggerRef = useRef<HTMLElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const pointerActiveRef = useRef(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const hasContent = content !== undefined && content !== null && content !== ''
  const open = !disabled && hasContent && (hovered || focused) && !dismissed

  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef: tooltipRef,
    align,
    preferredSide: side,
    onClose: () => setDismissed(true),
  })

  if (!hasContent) return children

  const target = (Array.isArray(children) ? children[0] : children) as ReactElement<Record<string, unknown>>
  if (!isValidElement<Record<string, unknown>>(target)) return children
  const childProps = target.props
  const childRef = childProps.ref as Ref<HTMLElement> | undefined
  const existingDescribedBy = typeof childProps['aria-describedby'] === 'string' ? childProps['aria-describedby'] : undefined
  const mergedDescribedBy = [existingDescribedBy, open ? tooltipId : undefined].filter(Boolean).join(' ') || undefined

  function show() {
    const trigger = triggerRef.current
    if (disabled || (onlyWhenTruncated && trigger && trigger.scrollWidth <= trigger.clientWidth)) {
      setDismissed(true)
      return
    }
    setDismissed(false)
    prepareHost()
  }

  const cloned = cloneElement(target, {
    ref: (node: HTMLElement | null) => {
      triggerRef.current = node
      assignRef(childRef, node)
    },
    title: undefined,
    'data-tooltip': typeof content === 'string' ? content : undefined,
    'aria-describedby': mergedDescribedBy,
    onMouseEnter: (event: MouseEvent<HTMLElement>) => {
      ;(childProps.onMouseEnter as ((e: MouseEvent<HTMLElement>) => void) | undefined)?.(event)
      setHovered(true)
      show()
    },
    onMouseLeave: (event: MouseEvent<HTMLElement>) => {
      ;(childProps.onMouseLeave as ((e: MouseEvent<HTMLElement>) => void) | undefined)?.(event)
      if (!(event.relatedTarget instanceof Node) || !tooltipRef.current?.contains(event.relatedTarget)) {
        setHovered(false)
      }
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      ;(childProps.onFocus as ((e: FocusEvent<HTMLElement>) => void) | undefined)?.(event)
      if (pointerActiveRef.current) return
      setFocused(true)
      show()
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      ;(childProps.onBlur as ((e: FocusEvent<HTMLElement>) => void) | undefined)?.(event)
      pointerActiveRef.current = false
      setFocused(false)
    },
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      ;(childProps.onPointerDown as ((e: PointerEvent<HTMLElement>) => void) | undefined)?.(event)
      pointerActiveRef.current = true
      setDismissed(true)
      setHovered(false)
      setFocused(false)
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      ;(childProps.onPointerUp as ((e: PointerEvent<HTMLElement>) => void) | undefined)?.(event)
      requestAnimationFrame(() => { pointerActiveRef.current = false })
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => {
      ;(childProps.onPointerCancel as ((e: PointerEvent<HTMLElement>) => void) | undefined)?.(event)
      pointerActiveRef.current = false
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      ;(childProps.onClick as ((e: MouseEvent<HTMLElement>) => void) | undefined)?.(event)
      pointerActiveRef.current = false
      setDismissed(true)
      setHovered(false)
      setFocused(false)
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      ;(childProps.onKeyDown as ((e: KeyboardEvent<HTMLElement>) => void) | undefined)?.(event)
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(true)
      }
    },
  })

  return (
    <>
      {cloned}
      {open && host
        ? createPortal(
            <div
              ref={tooltipRef}
              id={tooltipId}
              role="tooltip"
              className="ui-tooltip"
              data-placement={position?.side}
              style={{
                position: 'fixed',
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                maxWidth: Math.min(position?.maxWidth ?? 280, 280),
                visibility: position ? 'visible' : 'hidden',
              }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={(event) => {
                if (!(event.relatedTarget instanceof Node) || !triggerRef.current?.contains(event.relatedTarget)) {
                  setHovered(false)
                }
              }}
            >
              {content}
            </div>,
            host,
          )
        : null}
    </>
  )
}

export function GlobalTitleTooltipBridge() {
  const triggerRef = useRef<HTMLElement | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<{ el: HTMLElement; text: string } | null>(null)
  const open = active !== null
  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef,
    align: 'center',
    preferredSide: 'above',
    onClose: () => setActive(null),
  })

  useEffect(() => {
    function resolveTarget(raw: EventTarget | null): { el: HTMLElement; text: string } | null {
      if (!(raw instanceof Element)) return null
      const candidate = raw.closest('[title], [data-upgraded-title]')
      if (!(candidate instanceof HTMLElement)) return null
      if (candidate.tagName === 'IFRAME') return null
      const currentTitle = candidate.getAttribute('title')
      if (currentTitle !== null) {
        const trimmed = currentTitle.trim()
        candidate.removeAttribute('title')
        if (trimmed) candidate.setAttribute('data-upgraded-title', trimmed)
      }
      const text = candidate.getAttribute('data-upgraded-title')?.trim()
      return text ? { el: candidate, text } : null
    }

    const handleOver = (event: Event) => {
      const next = resolveTarget(event.target)
      if (!next) {
        if (active && !(event.target instanceof Node && (active.el.contains(event.target) || popupRef.current?.contains(event.target)))) {
          setActive(null)
        }
        return
      }
      if (active?.el === next.el && active.text === next.text) return
      triggerRef.current = next.el
      setActive(next)
      prepareHost()
    }

    const handleOut = (event: MouseEvent | globalThis.MouseEvent) => {
      if (!active) return
      const related = event.relatedTarget as Node | null
      if (related && (active.el.contains(related) || popupRef.current?.contains(related))) return
      setActive(null)
    }

    const handleDismiss = () => setActive(null)
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setActive(null)
    }

    document.addEventListener('mouseover', handleOver, true)
    document.addEventListener('focusin', handleOver, true)
    document.addEventListener('mouseout', handleOut, true)
    document.addEventListener('focusout', handleDismiss, true)
    document.addEventListener('pointerdown', handleDismiss, true)
    document.addEventListener('keydown', handleKey, true)
    return () => {
      document.removeEventListener('mouseover', handleOver, true)
      document.removeEventListener('focusin', handleOver, true)
      document.removeEventListener('mouseout', handleOut, true)
      document.removeEventListener('focusout', handleDismiss, true)
      document.removeEventListener('pointerdown', handleDismiss, true)
      document.removeEventListener('keydown', handleKey, true)
    }
  }, [active, prepareHost])

  if (!open || !host || !active) return null
  return createPortal(
    <div
      ref={popupRef}
      role="tooltip"
      className="ui-tooltip"
      data-placement={position?.side}
      style={{
        position: 'fixed',
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        maxWidth: Math.min(position?.maxWidth ?? 280, 280),
        visibility: position ? 'visible' : 'hidden',
        pointerEvents: 'none',
      }}
    >
      {active.text}
    </div>,
    host,
  )
}

export function PresenceDot({ online, error = false, label }: { online: boolean; error?: boolean; label: string }) {
  const stateClass = error ? 'error' : online ? 'online' : ''
  return (
    <Tooltip content={label}>
      <span className={`presence-dot${stateClass ? ` ${stateClass}` : ''}`} role="img" aria-label={label}>
        <i aria-hidden="true" />
      </span>
    </Tooltip>
  )
}

export const statusNames: Record<SessionStatus, string> = { opening: '正在连接', idle: '等待消息', running: '正在运行', waiting_permission: '等待审批', closing: '正在关闭', closed: '已关闭', error: '出错', interrupted: '已中断', disconnected: '连接中断' }
export function Status({ status }: { status: SessionStatus }) {
  const label = statusNames[status]
  const dotOnly = status === 'idle'
  const pill = (
    <span className={`status status-${status}${dotOnly ? ' status-dot-only' : ''}`} aria-label={label}>
      <i aria-hidden="true" />
      <span className={dotOnly ? 'sr-only' : undefined}>{label}</span>
    </span>
  )
  return dotOnly ? <Tooltip content={label}>{pill}</Tooltip> : pill
}

const messageTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export function time(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '未知时间' : messageTime.format(date)
}
