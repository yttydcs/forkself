import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import './nav-tree.css'

export type NavTreeSemantics = 'navigation' | 'tree'

type NavTreeContextValue = {
  semantics: NavTreeSemantics
  depth: number
  disabled: boolean
  focusedKey: string | null
  setFocusedKey: (key: string) => void
  focusMain: (target: HTMLButtonElement | null | undefined) => void
}

const defaultNavTreeContext: NavTreeContextValue = {
  semantics: 'navigation',
  depth: 0,
  disabled: false,
  focusedKey: null,
  setFocusedKey: () => {},
  focusMain: (target) => { target?.focus() },
}

const NavTreeContext = createContext<NavTreeContextValue>(defaultNavTreeContext)

function getVisibleMains(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('[data-nav-tree-main]')].filter(
    (el) => !el.disabled && !el.closest('[hidden]'),
  )
}

function findDirectChildGroup(node: HTMLElement): HTMLElement | null {
  for (const child of node.children) {
    if (child instanceof HTMLElement && child.classList.contains('nav-tree-group')) return child
  }
  return null
}

function findDirectRowMain(node: HTMLElement): HTMLButtonElement | null {
  for (const child of node.children) {
    if (child instanceof HTMLElement && child.classList.contains('nav-tree-row')) {
      return child.querySelector<HTMLButtonElement>('[data-nav-tree-main]')
    }
  }
  return null
}

function findFirstChildMain(main: HTMLButtonElement | null): HTMLButtonElement | null {
  const node = main?.closest<HTMLElement>('[data-nav-tree-node]')
  const group = node ? findDirectChildGroup(node) : null
  return group?.querySelector<HTMLButtonElement>('[data-nav-tree-main]:not(:disabled)') ?? null
}

function findParentMain(main: HTMLButtonElement | null): HTMLButtonElement | null {
  const node = main?.closest<HTMLElement>('[data-nav-tree-node]')
  const parentNode = node?.parentElement?.closest<HTMLElement>('[data-nav-tree-node]')
  if (!parentNode) return null
  const parentMain = findDirectRowMain(parentNode)
  return parentMain && !parentMain.disabled ? parentMain : null
}

export type NavTreeProps = {
  label: string
  semantics?: NavTreeSemantics
  disabled?: boolean
  className?: string
  children: ReactNode
}

export function NavTree({
  label,
  semantics = 'navigation',
  disabled = false,
  className = '',
  children,
}: NavTreeProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)

  const focusMain = useCallback(
    (target: HTMLButtonElement | null | undefined) => {
      if (!target) return
      if (semantics === 'tree' && target.dataset.navTreeKey) {
        setFocusedKey(target.dataset.navTreeKey)
      }
      target.focus()
    },
    [semantics],
  )

  useLayoutEffect(() => {
    if (semantics !== 'tree') return
    const container = containerRef.current
    if (!container) return
    const mains = getVisibleMains(container)
    if (mains.length === 0) return
    if (focusedKey !== null && mains.some((el) => el.dataset.navTreeKey === focusedKey)) return
    const fallbackEl = mains.find((el) => el.getAttribute('aria-selected') === 'true') ?? mains[0]
    const fallbackKey = fallbackEl.dataset.navTreeKey ?? null
    const hadTreeFocus = container.contains(document.activeElement)
    if (fallbackKey !== focusedKey) setFocusedKey(fallbackKey)
    if (hadTreeFocus && document.activeElement !== fallbackEl) fallbackEl.focus()
  })

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || !(event.target instanceof HTMLElement)) return
    const container = containerRef.current
    if (!container || !container.contains(event.target)) return
    const isMain = event.target.hasAttribute('data-nav-tree-main')
    const isTwistie = event.target.hasAttribute('data-nav-tree-twistie')
    if (!isMain && !isTwistie) return

    const row = event.target.closest<HTMLElement>('[data-nav-tree-row]')
    const main = row?.querySelector<HTMLButtonElement>('[data-nav-tree-main]')
    if (!main || main.disabled) return

    const visibleMains = getVisibleMains(container)
    const index = visibleMains.indexOf(main)
    if (index < 0) return

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusMain(visibleMains[Math.min(index + 1, visibleMains.length - 1)])
        break
      case 'ArrowUp':
        event.preventDefault()
        focusMain(visibleMains[Math.max(index - 1, 0)])
        break
      case 'Home':
        event.preventDefault()
        focusMain(visibleMains[0])
        break
      case 'End':
        event.preventDefault()
        focusMain(visibleMains[visibleMains.length - 1])
        break
    }
  }

  const contextValue = useMemo<NavTreeContextValue>(
    () => ({
      semantics,
      depth: 0,
      disabled,
      focusedKey,
      setFocusedKey,
      focusMain,
    }),
    [semantics, disabled, focusedKey, focusMain],
  )

  return (
    <NavTreeContext.Provider value={contextValue}>
      <div
        ref={containerRef}
        role={semantics === 'tree' ? 'tree' : undefined}
        aria-label={label}
        className={`nav-tree${className ? ` ${className}` : ''}`}
        onKeyDown={handleKeyDown}
      >
        {children}
      </div>
    </NavTreeContext.Provider>
  )
}

export type NavTreeItemProps = {
  nodeKey?: string
  label: string
  ariaLabel?: string
  ariaDescribedBy?: string
  icon?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  selected?: boolean
  onSelect?: () => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  expandable?: boolean
  expanded?: boolean
  expandDisabled?: boolean
  expandLabel?: string
  expandToggleDisabled?: boolean
  onToggle?: () => void
  draggable?: boolean
  onDragStart?: (event: DragEvent<HTMLElement>) => void
  onDragEnd?: () => void
  dropActive?: boolean
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void
  onDragLeave?: (event: DragEvent<HTMLDivElement>) => void
  onDrop?: (event: DragEvent<HTMLDivElement>) => void
  disabled?: boolean
  muted?: boolean
  emphasis?: 'root' | 'default'
  groupLabel?: string
  afterGroup?: ReactNode
  className?: string
  children?: ReactNode
}

export function NavTreeItem({
  nodeKey,
  label,
  ariaLabel,
  ariaDescribedBy,
  icon,
  meta,
  actions,
  selected = false,
  onSelect,
  onContextMenu,
  expandable = false,
  expanded = false,
  expandDisabled = false,
  expandLabel,
  expandToggleDisabled = false,
  onToggle,
  draggable = false,
  onDragStart,
  onDragEnd,
  dropActive = false,
  onDragOver,
  onDragLeave,
  onDrop,
  disabled = false,
  muted = false,
  emphasis = 'default',
  groupLabel,
  afterGroup,
  className = '',
  children,
}: NavTreeItemProps) {
  const ctx = useContext(NavTreeContext)
  const fallbackId = useId()
  const groupId = useId()
  const mainRef = useRef<HTMLButtonElement>(null)

  const itemKey = nodeKey ?? fallbackId
  const isTree = ctx.semantics === 'tree'
  const isDisabled = disabled || ctx.disabled
  const isExpanded = expandable && !expandDisabled && expanded
  const canToggle = expandable && !expandDisabled && !expandToggleDisabled && !isDisabled && Boolean(onToggle)
  const hasSelect = Boolean(onSelect)
  const isFullToggleRow = expandable && !hasSelect && !isTree
  const hasIcon = icon !== undefined && icon !== null
  const usesIconSwap = expandable && hasIcon
  const canSwapToChevron = usesIconSwap && canToggle
  const hasLeadingTwistie = expandable && !isFullToggleRow

  const childContext = useMemo<NavTreeContextValue>(
    () => ({ ...ctx, depth: ctx.depth + 1 }),
    [ctx],
  )

  const chevron = isExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />
  const resolvedExpandLabel = expandLabel ?? `${isExpanded ? '收起' : '展开'} ${label}`
  const resolvedTabIndex = isTree
    ? (isDisabled ? -1 : ctx.focusedKey !== null ? (ctx.focusedKey === itemKey ? 0 : -1) : selected ? 0 : -1)
    : undefined
  const resolvedAriaLabel = ariaLabel ?? (isTree && meta ? label : undefined)

  function handleMainClick() {
    if (isDisabled) return
    if (isTree) ctx.setFocusedKey(itemKey)
    if (hasSelect) {
      onSelect?.()
    } else if (canToggle) {
      onToggle?.()
    }
  }

  function handleMainDoubleClick() {
    if (hasSelect && canToggle) onToggle?.()
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isDisabled || !(event.target instanceof HTMLElement)) return
    const isMain = event.target === mainRef.current
    const isTwistie = event.target.hasAttribute('data-nav-tree-twistie')
    if (!isMain && !isTwistie) return

    switch (event.key) {
      case 'ArrowRight':
        if (!expandable) break
        event.preventDefault()
        if (!isExpanded) {
          if (canToggle) onToggle?.()
        } else {
          ctx.focusMain(findFirstChildMain(mainRef.current))
        }
        break
      case 'ArrowLeft':
        if (expandable && isExpanded && canToggle) {
          event.preventDefault()
          onToggle?.()
        } else {
          const parentMain = findParentMain(mainRef.current)
          if (parentMain) {
            event.preventDefault()
            ctx.focusMain(parentMain)
          }
        }
        break
      case ' ':
        if (isMain && (isTree || isFullToggleRow)) {
          event.preventDefault()
          handleMainClick()
        }
        break
      case 'Enter':
        if (isMain) {
          event.preventDefault()
          handleMainClick()
        }
        break
    }
  }

  const mainButton = (
    <button
      ref={mainRef}
      type="button"
      className={`nav-tree-main${isFullToggleRow ? ' is-toggle-row' : ''}${hasLeadingTwistie ? ' has-leading-twistie' : ''}${!hasSelect ? ' is-static' : ''}`}
      data-nav-tree-main=""
      data-nav-tree-key={itemKey}
      role={isTree ? 'treeitem' : undefined}
      aria-level={isTree ? ctx.depth + 1 : undefined}
      aria-selected={isTree ? Boolean(selected) : undefined}
      aria-current={!isTree && hasSelect && selected ? 'page' : undefined}
      aria-expanded={
        isTree
          ? (expandable && !expandDisabled ? isExpanded : undefined)
          : (isFullToggleRow && !expandDisabled ? isExpanded : undefined)
      }
      aria-owns={isTree && isExpanded ? groupId : undefined}
      aria-label={resolvedAriaLabel}
      aria-describedby={ariaDescribedBy}
      tabIndex={resolvedTabIndex}
      disabled={isDisabled}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onFocus={isTree ? () => { if (ctx.focusedKey !== itemKey) ctx.setFocusedKey(itemKey) } : undefined}
      onClick={handleMainClick}
      onDoubleClick={handleMainDoubleClick}
    >
      {isFullToggleRow ? (
        hasIcon ? (
          <span
            className={`nav-tree-twistie is-decorative has-icon-swap${canSwapToChevron ? ' can-swap' : ''}`}
            aria-hidden="true"
          >
            <span className="nav-tree-icon nav-tree-slot-icon">{icon}</span>
            <span className="nav-tree-slot-chevron">{chevron}</span>
          </span>
        ) : (
          <span className="nav-tree-twistie is-decorative" aria-hidden="true">
            {chevron}
          </span>
        )
      ) : !expandable && hasIcon ? (
        <span className="nav-tree-icon">{icon}</span>
      ) : null}
      <span className="nav-tree-label">{label}</span>
      {meta !== undefined && meta !== null ? (
        <span className="nav-tree-meta">{meta}</span>
      ) : null}
    </button>
  )

  const showGroup = isExpanded && (isTree || (children !== undefined && children !== null && children !== false))

  return (
    <div className={`nav-tree-node${className ? ` ${className}` : ''}`} data-nav-tree-node="">
      <div
        className={`nav-tree-row${selected ? ' is-selected' : ''}${dropActive ? ' is-drop-target' : ''}${emphasis === 'root' ? ' is-root' : ''}${muted ? ' is-muted' : ''}${isDisabled ? ' is-disabled' : ''}`}
        data-nav-tree-row=""
        onKeyDown={handleRowKeyDown}
        onContextMenu={onContextMenu}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {hasLeadingTwistie ? (
          <button
            type="button"
            className={`nav-tree-twistie${usesIconSwap ? ` has-icon-swap${canSwapToChevron ? ' can-swap' : ''}` : ''}`}
            data-nav-tree-twistie=""
            tabIndex={isTree ? -1 : undefined}
            disabled={isDisabled || expandDisabled || expandToggleDisabled}
            aria-expanded={expandDisabled ? undefined : isExpanded}
            aria-label={resolvedExpandLabel}
            onClick={() => {
              if (canToggle) onToggle?.()
              if (isTree) mainRef.current?.focus()
            }}
          >
            {usesIconSwap ? (
              <>
                <span className="nav-tree-icon nav-tree-slot-icon" aria-hidden="true">{icon}</span>
                <span className="nav-tree-slot-chevron" aria-hidden="true">{chevron}</span>
              </>
            ) : chevron}
          </button>
        ) : null}
        {mainButton}
        {actions ? <div className="nav-tree-actions">{actions}</div> : null}
      </div>
      {showGroup ? (
        <NavTreeContext.Provider value={childContext}>
          <div className="nav-tree-group" role="group" id={groupId} aria-label={groupLabel}>
            {children}
          </div>
        </NavTreeContext.Provider>
      ) : null}
      {afterGroup}
    </div>
  )
}
