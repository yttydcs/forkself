import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search } from 'lucide-react'
import { Tooltip } from './ui'
import './choice-picker.css'

export type ChoiceOption<T extends string = string> = {
  value: T
  label: string
  description?: string
  disabled?: boolean
  icon?: ReactNode
}

type PopoverPosition = {
  left: number
  top: number
  minWidth: number
  maxWidth: number
  maxHeight: number
  side: 'above' | 'below'
}

function isImeComposing(event: ReactKeyboardEvent): boolean {
  return Boolean(event.nativeEvent.isComposing || event.keyCode === 229)
}

function scrollElementIntoView(container: HTMLElement, item: HTMLElement): void {
  const itemBounds = item.getBoundingClientRect()
  const containerBounds = container.getBoundingClientRect()
  if (containerBounds.height > 0 && itemBounds.height > 0) {
    if (itemBounds.top < containerBounds.top) {
      container.scrollTop -= containerBounds.top - itemBounds.top
    } else if (itemBounds.bottom > containerBounds.bottom) {
      container.scrollTop += itemBounds.bottom - containerBounds.bottom
    }
    return
  }

  const viewTop = container.scrollTop
  const viewBottom = viewTop + container.clientHeight
  const itemTop = item.offsetTop
  const itemBottom = itemTop + item.offsetHeight
  if (itemTop < viewTop) {
    container.scrollTop = itemTop
  } else if (container.clientHeight > 0 && itemBottom > viewBottom) {
    container.scrollTop = itemBottom - container.clientHeight
  }
}

export function ChoicePicker<T extends string = string>({
  label,
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  searchable = false,
  className = '',
  compact = false,
  inlineLabel = false,
  triggerIcon,
  triggerTitle,
  compactTier,
  showPopoverHeader = false,
  footerAction,
  align = 'start',
  preferredSide = 'below',
}: {
  label: string
  value: T | ''
  options: ChoiceOption<T>[]
  onChange: (value: T) => void
  placeholder?: string
  disabled?: boolean
  searchable?: boolean
  className?: string
  compact?: boolean
  inlineLabel?: boolean
  triggerIcon?: ReactNode
  triggerTitle?: string
  compactTier?: 'secondary' | 'primary' | 'native'
  showPopoverHeader?: boolean
  footerAction?: { label: string; onSelect: () => void }
  align?: 'start' | 'end'
  preferredSide?: 'above' | 'below'
}) {
  const [open, setOpen] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [position, setPosition] = useState<PopoverPosition | null>(null)
  const [query, setQuery] = useState('')
  const [filterQuery, setFilterQuery] = useState('')
  const [activeValue, setActiveValue] = useState<T | null>(null)
  const [openDirection, setOpenDirection] = useState<'first' | 'last'>('first')

  const triggerId = useId()
  const labelId = useId()
  const valueId = useId()
  const listboxId = useId()

  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const headerWrapRef = useRef<HTMLDivElement>(null)
  const searchWrapRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listboxRef = useRef<HTMLDivElement>(null)
  const footerWrapRef = useRef<HTMLDivElement>(null)
  const footerButtonRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<(HTMLDivElement | null)[]>([])

  const composingRef = useRef(false)
  const initialFocusPendingRef = useRef(false)
  const measureRef = useRef<(() => void) | null>(null)
  const onChangeRef = useRef(onChange)
  const footerActionRef = useRef(footerAction)
  onChangeRef.current = onChange
  footerActionRef.current = footerAction

  const isOpen = open && !disabled
  const positioned = position !== null

  const selectedOption = value !== '' ? options.find((opt) => opt.value === value) : undefined
  const isPlaceholder = !selectedOption
  const isUnresolved = value !== '' && !selectedOption
  const displayValue = selectedOption
    ? selectedOption.label
    : placeholder ?? (options.length === 0 ? '暂无可选项' : '请选择')

  const normalizedQuery = searchable ? filterQuery.trim().toLowerCase() : ''
  const visibleOptions = normalizedQuery
    ? options.filter(
        (opt) =>
          opt.label.toLowerCase().includes(normalizedQuery) ||
          (opt.description?.toLowerCase().includes(normalizedQuery) ?? false),
      )
    : options

  const enabledIndices: number[] = []
  for (let i = 0; i < visibleOptions.length; i += 1) {
    if (!visibleOptions[i].disabled) {
      enabledIndices.push(i)
    }
  }

  let resolvedActiveIndex = -1
  if (activeValue !== null) {
    resolvedActiveIndex = visibleOptions.findIndex((opt) => opt.value === activeValue && !opt.disabled)
  }
  if (resolvedActiveIndex === -1 && value !== '') {
    resolvedActiveIndex = visibleOptions.findIndex((opt) => opt.value === value && !opt.disabled)
  }
  if (resolvedActiveIndex === -1 && enabledIndices.length > 0) {
    resolvedActiveIndex = openDirection === 'last' ? enabledIndices[enabledIndices.length - 1] : enabledIndices[0]
  }

  optionRefs.current.length = visibleOptions.length

  function getOptionId(index: number): string {
    return `${listboxId}-opt-${index}`
  }

  const closePopover = useCallback((restoreFocus: boolean) => {
    composingRef.current = false
    initialFocusPendingRef.current = false
    setOpen(false)
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [])

  function openPopover(direction: 'first' | 'last') {
    if (disabled) return
    composingRef.current = false
    setQuery('')
    setFilterQuery('')
    setActiveValue(null)
    setOpenDirection(direction)
    initialFocusPendingRef.current = true
    setHost(triggerRef.current?.closest('dialog') ?? document.body)
    setPosition(null)
    setOpen(true)
  }

  function commitSelection(candidateValue: T) {
    if (disabled) return
    const current = options.find((opt) => opt.value === candidateValue)
    if (!current || current.disabled) return
    closePopover(true)
    if (current.value !== value) {
      onChangeRef.current(current.value)
    }
  }

  function handleFooterAction() {
    const action = footerActionRef.current
    composingRef.current = false
    initialFocusPendingRef.current = false
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
    action?.onSelect()
  }

  function activateIndex(index: number) {
    const target = visibleOptions[index]
    if (!target || target.disabled) return
    setActiveValue(target.value)
    const optionEl = optionRefs.current[index]
    if (optionEl && listboxRef.current) {
      scrollElementIntoView(listboxRef.current, optionEl)
    }
    if (!searchable) {
      optionEl?.focus({ preventScroll: true })
    }
  }

  useEffect(() => {
    if (disabled && open) {
      composingRef.current = false
      initialFocusPendingRef.current = false
      setOpen(false)
    }
  }, [disabled, open])

  const hasFooterAction = Boolean(footerAction)

  useLayoutEffect(() => {
    if (!isOpen || !host) {
      measureRef.current = null
      return
    }
    const popover = popoverRef.current
    const trigger = triggerRef.current
    if (!popover || !trigger) return

    let frameId: number | null = null

    function measure() {
      const anchor = trigger!.getBoundingClientRect()
      const popup = popover!.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const edge = 8
      const gap = 4

      const maxWidth = Math.max(1, viewportWidth - edge * 2)
      const minWidth = Math.min(maxWidth, Math.max(Math.round(anchor.width), compact ? 196 : 220))
      const width = Math.min(Math.max(popup.width, minWidth), maxWidth)

      const contentHeight =
        (headerWrapRef.current?.offsetHeight ?? 0) +
        (searchWrapRef.current?.offsetHeight ?? 0) +
        (listboxRef.current?.scrollHeight ?? 0) +
        (footerWrapRef.current?.offsetHeight ?? 0)
      const naturalHeight = Math.max(popup.height, popover!.scrollHeight, contentHeight)

      const below = viewportTop + viewportHeight - edge - anchor.bottom - gap
      const above = anchor.top - viewportTop - edge - gap
      const side: 'above' | 'below' =
        preferredSide === 'above'
          ? naturalHeight > above && below > above
            ? 'below'
            : 'above'
          : naturalHeight > below && above > below
            ? 'above'
            : 'below'

      const maxHeight = Math.max(1, Math.min(320, viewportHeight - edge * 2, side === 'above' ? above : below))
      const height = Math.min(popup.height, maxHeight)

      const desiredLeft = align === 'end' ? anchor.right - width : anchor.left
      const left = Math.round(
        Math.max(viewportLeft + edge, Math.min(desiredLeft, viewportLeft + viewportWidth - edge - width)),
      )
      const desiredTop = side === 'above' ? anchor.top - gap - height : anchor.bottom + gap
      const top = Math.round(
        Math.max(viewportTop + edge, Math.min(desiredTop, viewportTop + viewportHeight - edge - height)),
      )

      const next: PopoverPosition = { left, top, minWidth, maxWidth, maxHeight, side }
      setPosition((current) =>
        current &&
        current.left === next.left &&
        current.top === next.top &&
        current.minWidth === next.minWidth &&
        current.maxWidth === next.maxWidth &&
        current.maxHeight === next.maxHeight &&
        current.side === next.side
          ? current
          : next,
      )
    }

    measureRef.current = measure
    measure()

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (frameId !== null) cancelAnimationFrame(frameId)
            frameId = requestAnimationFrame(() => {
              frameId = null
              measure()
            })
          })
    observer?.observe(popover)

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      observer?.disconnect()
      if (measureRef.current === measure) {
        measureRef.current = null
      }
    }
  }, [isOpen, host, compact, searchable, showPopoverHeader, align, preferredSide, visibleOptions.length, hasFooterAction])

  useEffect(() => {
    if (!isOpen || !host || !positioned) return

    if (initialFocusPendingRef.current) {
      initialFocusPendingRef.current = false
      if (searchable) {
        searchRef.current?.focus({ preventScroll: true })
      } else if (resolvedActiveIndex !== -1) {
        optionRefs.current[resolvedActiveIndex]?.focus({ preventScroll: true })
      } else {
        listboxRef.current?.focus({ preventScroll: true })
      }

      const selectedIndex = value !== '' ? visibleOptions.findIndex((opt) => opt.value === value) : -1
      const scrollTargetIndex = selectedIndex !== -1 ? selectedIndex : resolvedActiveIndex
      if (scrollTargetIndex !== -1 && listboxRef.current && optionRefs.current[scrollTargetIndex]) {
        scrollElementIntoView(listboxRef.current, optionRefs.current[scrollTargetIndex]!)
      }
      return
    }

    if (!searchable) {
      const activeEl = document.activeElement
      if (footerWrapRef.current?.contains(activeEl)) return
      const validOptionFocused =
        activeEl instanceof HTMLElement &&
        (listboxRef.current?.contains(activeEl) ?? false) &&
        activeEl.getAttribute('role') === 'option' &&
        activeEl.getAttribute('aria-disabled') !== 'true'

      if (!validOptionFocused && (popoverRef.current?.contains(activeEl) || activeEl === document.body || activeEl === null)) {
        if (resolvedActiveIndex !== -1) {
          optionRefs.current[resolvedActiveIndex]?.focus({ preventScroll: true })
        } else {
          listboxRef.current?.focus({ preventScroll: true })
        }
      }
    }
  }, [isOpen, host, positioned, searchable, resolvedActiveIndex, value, visibleOptions])

  useEffect(() => {
    if (!isOpen || !host || !positioned) return

    const handleOutside = (event: Event) => {
      const target = event.target as Node | null
      if (!wrapperRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        closePopover(false)
      }
    }

    const handleViewportChange = (event: Event) => {
      if (
        event.type === 'scroll' &&
        event.target instanceof Node &&
        (popoverRef.current?.contains(event.target) || !event.target.contains(triggerRef.current))
      ) {
        return
      }

      const trigger = triggerRef.current
      if (!trigger) return

      const anchor = trigger.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight

      const hasTriggerBox = anchor.width > 0 || anchor.height > 0
      const offscreen =
        hasTriggerBox &&
        (anchor.bottom <= viewportTop ||
          anchor.top >= viewportTop + viewportHeight ||
          anchor.right <= viewportLeft ||
          anchor.left >= viewportLeft + viewportWidth)

      if (offscreen) {
        const hadFocus = popoverRef.current?.contains(document.activeElement) ?? false
        closePopover(hadFocus)
        return
      }

      measureRef.current?.()
    }

    document.addEventListener('pointerdown', handleOutside, true)
    document.addEventListener('mousedown', handleOutside, true)
    window.addEventListener('scroll', handleViewportChange, true)
    window.addEventListener('resize', handleViewportChange)
    window.visualViewport?.addEventListener('resize', handleViewportChange)
    window.visualViewport?.addEventListener('scroll', handleViewportChange)

    return () => {
      document.removeEventListener('pointerdown', handleOutside, true)
      document.removeEventListener('mousedown', handleOutside, true)
      window.removeEventListener('scroll', handleViewportChange, true)
      window.removeEventListener('resize', handleViewportChange)
      window.visualViewport?.removeEventListener('resize', handleViewportChange)
      window.visualViewport?.removeEventListener('scroll', handleViewportChange)
    }
  }, [isOpen, host, positioned, closePopover])

  useEffect(() => {
    if (!isOpen) return
    const handleAccountSuspended = () => closePopover(false)
    window.addEventListener('aibuilder:account-suspended', handleAccountSuspended)
    return () => window.removeEventListener('aibuilder:account-suspended', handleAccountSuspended)
  }, [isOpen, closePopover])

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!isOpen) {
        openPopover(event.key === 'ArrowUp' ? 'last' : 'first')
      } else if (enabledIndices.length > 0) {
        const idx = event.key === 'ArrowUp' ? enabledIndices[enabledIndices.length - 1] : enabledIndices[0]
        activateIndex(idx)
      }
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (isOpen) {
        closePopover(true)
      } else {
        openPopover('first')
      }
      return
    }
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault()
      event.stopPropagation()
      closePopover(true)
    }
  }

  function handlePopoverKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const inFooter = footerWrapRef.current?.contains(event.target as Node | null) ?? false

    if (inFooter) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closePopover(true)
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        handleFooterAction()
        return
      }
      if (event.key === 'Tab') {
        if (event.shiftKey) {
          event.preventDefault()
          if (searchable) {
            searchRef.current?.focus({ preventScroll: true })
          } else if (resolvedActiveIndex !== -1) {
            optionRefs.current[resolvedActiveIndex]?.focus({ preventScroll: true })
          } else {
            listboxRef.current?.focus({ preventScroll: true })
          }
        } else {
          triggerRef.current?.focus({ preventScroll: true })
          setOpen(false)
        }
      }
      return
    }

    if (composingRef.current || isImeComposing(event)) {
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePopover(true)
      return
    }

    if (event.key === 'Tab') {
      if (!event.shiftKey && footerButtonRef.current) {
        event.preventDefault()
        footerButtonRef.current.focus({ preventScroll: true })
        return
      }
      triggerRef.current?.focus({ preventScroll: true })
      setOpen(false)
      return
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (enabledIndices.length === 0) return
      const currentPos = enabledIndices.indexOf(resolvedActiveIndex)
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const nextIndex =
        currentPos === -1
          ? event.key === 'ArrowDown'
            ? enabledIndices[0]
            : enabledIndices[enabledIndices.length - 1]
          : enabledIndices[(currentPos + delta + enabledIndices.length) % enabledIndices.length]
      activateIndex(nextIndex)
      return
    }

    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      if (enabledIndices.length === 0) return
      activateIndex(event.key === 'Home' ? enabledIndices[0] : enabledIndices[enabledIndices.length - 1])
      return
    }

    if (event.key === 'Enter' || (!searchable && event.key === ' ')) {
      event.preventDefault()
      if (resolvedActiveIndex !== -1) {
        const candidate = visibleOptions[resolvedActiveIndex]
        if (candidate && !candidate.disabled) {
          commitSelection(candidate.value)
        }
      }
    }
  }

  const resolvedTriggerIcon = selectedOption?.icon ?? triggerIcon
  const resolvedTriggerTitle = triggerTitle ?? (compact ? `${label}：${displayValue}` : undefined)
  const triggerBtn = (
    <button
      ref={triggerRef}
      id={triggerId}
      type="button"
      className="choice-picker-trigger"
      disabled={disabled}
      aria-haspopup="listbox"
      aria-expanded={isOpen}
      aria-controls={isOpen ? listboxId : undefined}
      aria-labelledby={`${labelId} ${valueId}`}
      data-placeholder={isPlaceholder || undefined}
      data-unresolved={isUnresolved || undefined}
      onClick={() => (isOpen ? closePopover(true) : openPopover('first'))}
      onKeyDown={handleTriggerKeyDown}
    >
      {resolvedTriggerIcon ? (
        <span className="choice-picker-trigger-icon" aria-hidden="true">
          {resolvedTriggerIcon}
        </span>
      ) : null}
      <span id={labelId} className={`choice-picker-trigger-label${inlineLabel ? ' choice-picker-inline-label' : ''}`}>
        {label}
      </span>
      <span
        id={valueId}
        className={`choice-picker-trigger-value${isPlaceholder ? ' is-placeholder' : ''}${selectedOption?.disabled ? ' is-disabled-value' : ''}`}
      >
        {displayValue}
      </span>
      <ChevronDown size={compact ? 13 : 14} className="choice-picker-chevron" aria-hidden="true" />
    </button>
  )

  return (
    <div
      ref={wrapperRef}
      className={`choice-picker${compact ? ' choice-picker-compact' : ''}${className ? ` ${className}` : ''}`}
      data-compact-tier={compactTier}
    >
      {resolvedTriggerTitle ? (
        <Tooltip content={resolvedTriggerTitle} disabled={isOpen}>
          {triggerBtn}
        </Tooltip>
      ) : triggerBtn}

      {isOpen && host
        ? createPortal(
            <div
              ref={popoverRef}
              className="choice-picker-popover"
              data-placement={position?.side}
              data-align={align}
              style={{
                position: 'fixed',
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                right: 'auto',
                minWidth: position?.minWidth,
                maxWidth: position?.maxWidth ?? 'calc(100vw - 16px)',
                maxHeight: position?.maxHeight ?? 'calc(100dvh - 16px)',
                visibility: position ? 'visible' : 'hidden',
              }}
              onKeyDown={handlePopoverKeyDown}
            >
              {showPopoverHeader ? (
                <div ref={headerWrapRef} className="choice-picker-header" aria-hidden="true">
                  {label}
                </div>
              ) : null}
              {searchable ? (
                <div ref={searchWrapRef} className="choice-picker-search">
                  <Search size={14} className="choice-picker-search-icon" aria-hidden="true" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="choice-picker-search-input"
                    role="combobox"
                    aria-label={`搜索 ${label}`}
                    aria-expanded={true}
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    aria-activedescendant={resolvedActiveIndex !== -1 ? getOptionId(resolvedActiveIndex) : undefined}
                    placeholder="搜索…"
                    value={query}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    onCompositionStart={() => {
                      composingRef.current = true
                    }}
                    onCompositionEnd={(event) => {
                      composingRef.current = false
                      const next = event.currentTarget.value
                      setQuery(next)
                      setFilterQuery(next)
                      setActiveValue(null)
                      setOpenDirection('first')
                    }}
                    onChange={(event) => {
                      const next = event.target.value
                      setQuery(next)
                      if (!composingRef.current) {
                        setFilterQuery(next)
                        setActiveValue(null)
                        setOpenDirection('first')
                      }
                    }}
                  />
                </div>
              ) : null}

              <div ref={listboxRef} id={listboxId} role="listbox" aria-label={label} tabIndex={-1} className="choice-picker-listbox">
                {options.length === 0 ? (
                  <div className="choice-picker-empty" role="status">
                    暂无可选项
                  </div>
                ) : visibleOptions.length === 0 ? (
                  <div className="choice-picker-empty" role="status">
                    无匹配选项
                  </div>
                ) : (
                  visibleOptions.map((option, index) => {
                    const isSelected = value !== '' && option.value === value
                    const isActive = index === resolvedActiveIndex
                    return (
                      <div
                        key={`${option.value}-${index}`}
                        ref={(el) => {
                          optionRefs.current[index] = el
                        }}
                        id={getOptionId(index)}
                        role="option"
                        tabIndex={!searchable && isActive ? 0 : -1}
                        aria-selected={isSelected}
                        aria-disabled={option.disabled || undefined}
                        data-active={isActive ? 'true' : undefined}
                        className="choice-picker-option"
                        onMouseDown={(event) => event.preventDefault()}
                        onPointerMove={() => {
                          if (!option.disabled && activeValue !== option.value) {
                            setActiveValue(option.value)
                            if (!searchable) {
                              optionRefs.current[index]?.focus({ preventScroll: true })
                            }
                          }
                        }}
                        onClick={() => commitSelection(option.value)}
                      >
                        {option.icon ? (
                          <span className="choice-picker-option-icon" aria-hidden="true">
                            {option.icon}
                          </span>
                        ) : null}
                        <span className="choice-picker-option-body">
                          <span className="choice-picker-option-label">{option.label}</span>
                          {option.description ? (
                            <span className="choice-picker-option-description">{option.description}</span>
                          ) : null}
                        </span>
                        <span className="choice-picker-option-check" aria-hidden="true">
                          {isSelected ? <Check size={14} /> : null}
                        </span>
                      </div>
                    )
                  })
                )}
              </div>

              {footerAction ? (
                <div ref={footerWrapRef} className="choice-picker-footer">
                  <button
                    ref={footerButtonRef}
                    type="button"
                    className="choice-picker-footer-action"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleFooterAction}
                  >
                    {footerAction.label}
                  </button>
                </div>
              ) : null}
            </div>,
            host,
          )
        : null}
    </div>
  )
}
