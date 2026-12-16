import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Folder, FolderPlus, GitBranch } from 'lucide-react'
import type { Workspace, WorkspaceKind } from './workspace-contract'
import { Tooltip, useFloatingPosition } from './ui'
import './choice-picker.css'
import './workspace-ui.css'

export type WorkspacePickerItem = {
  key: string
  workspaceId?: string
  name: string
  kind: WorkspaceKind
  path: string
  branchName?: string
  originLabel?: string
  isDefault?: boolean
  disabled?: boolean
  workspace?: Workspace
}

type WorkspacePickerProps = {
  items: readonly WorkspacePickerItem[]
  selectedKey: string
  onSelect: (item: WorkspacePickerItem) => void
  onDeriveBranch?: () => void
  deriveDisabled?: boolean
  onCreateMain?: () => void
  createMainLabel?: string
  createMainDisabled?: boolean
  disabled?: boolean
  loading?: boolean
  placeholder?: string
  compactTier?: 'secondary' | 'primary'
}

export function WorkspacePicker({
  items,
  selectedKey,
  onSelect,
  onDeriveBranch,
  deriveDisabled = false,
  onCreateMain,
  createMainLabel = '绑定主工作区目录…',
  createMainDisabled = false,
  disabled = false,
  loading = false,
  placeholder = '选择工作区',
  compactTier = 'secondary',
}: WorkspacePickerProps) {
  const [open, setOpen] = useState(false)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const triggerId = useId()
  const labelId = useId()
  const valueId = useId()
  const listboxId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const listboxRef = useRef<HTMLDivElement>(null)

  const isOpen = open && !disabled

  const mainItems = useMemo(() => items.filter((item) => item.kind === 'main'), [items])
  const branchItems = useMemo(() => items.filter((item) => item.kind === 'branch'), [items])
  const orderedItems = useMemo(() => [...mainItems, ...branchItems], [mainItems, branchItems])
  const enabledItems = useMemo(() => orderedItems.filter((item) => !item.disabled), [orderedItems])

  const selectedItem = useMemo(
    () => orderedItems.find((item) => item.key === selectedKey),
    [orderedItems, selectedKey],
  )

  const { host, position, prepareHost } = useFloatingPosition({
    open: isOpen,
    triggerRef,
    popupRef,
    wrapperRef,
    align: 'start',
    preferredSide: 'below',
    onClose: (restoreFocus) => {
      setOpen(false)
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
    },
  })

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const resolvedActiveKey = useMemo(() => {
    if (activeKey && enabledItems.some((item) => item.key === activeKey)) return activeKey
    if (selectedItem && !selectedItem.disabled) return selectedItem.key
    return enabledItems[0]?.key ?? null
  }, [activeKey, enabledItems, selectedItem])
  const activeIndex = orderedItems.findIndex((item) => item.key === resolvedActiveKey)
  const positioned = Boolean(position)

  useEffect(() => {
    if (isOpen && positioned) listboxRef.current?.focus({ preventScroll: true })
  }, [isOpen, positioned])

  useEffect(() => {
    listboxRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, isOpen])

  function openMenu() {
    if (disabled) return
    setActiveKey(selectedItem?.key ?? enabledItems[0]?.key ?? null)
    prepareHost()
    setOpen(true)
  }

  function closeMenu(restoreFocus = false) {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  function commit(item: WorkspacePickerItem) {
    if (item.disabled) return
    closeMenu(true)
    if (item.key !== selectedKey) {
      onSelect(item)
    }
  }

  function moveActive(delta: number) {
    if (!enabledItems.length) return
    const currentIndex = enabledItems.findIndex((item) => item.key === resolvedActiveKey)
    const nextIndex = currentIndex < 0
      ? (delta > 0 ? 0 : enabledItems.length - 1)
      : (currentIndex + delta + enabledItems.length) % enabledItems.length
    setActiveKey(enabledItems[nextIndex].key)
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!isOpen) openMenu()
      else moveActive(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (isOpen) closeMenu(true)
      else openMenu()
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault()
      event.stopPropagation()
      closeMenu(true)
    }
  }

  function handlePopoverKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu(true)
      return
    }
    if (event.target !== listboxRef.current) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveActive(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Home' && enabledItems.length > 0) {
      event.preventDefault()
      setActiveKey(enabledItems[0].key)
      return
    }
    if (event.key === 'End' && enabledItems.length > 0) {
      event.preventDefault()
      setActiveKey(enabledItems[enabledItems.length - 1].key)
      return
    }
    if ((event.key === 'Enter' || event.key === ' ') && resolvedActiveKey) {
      const target = enabledItems.find((item) => item.key === resolvedActiveKey)
      if (target) {
        event.preventDefault()
        commit(target)
      }
    }
  }

  const displayName = selectedItem
    ? selectedItem.name
    : loading
      ? '正在同步工作区…'
      : placeholder

  const triggerTooltip = selectedItem
    ? [
        selectedItem.kind === 'branch' && selectedItem.branchName ? `分支：${selectedItem.branchName}` : null,
        selectedItem.kind === 'branch' && selectedItem.originLabel ? `派生自：${selectedItem.originLabel}` : null,
        selectedItem.path,
      ].filter(Boolean).join(' · ')
    : `工作区：${displayName}`

  const triggerIcon = selectedItem?.kind === 'branch'
    ? <GitBranch size={13} aria-hidden="true" />
    : <Folder size={13} aria-hidden="true" />

  const renderOption = (item: WorkspacePickerItem, index: number) => {
    const isSelected = item.key === selectedKey
    const isActive = item.key === resolvedActiveKey
    const optionTip = item.kind === 'branch'
      ? [
          item.branchName ? `分支 ${item.branchName}` : null,
          item.originLabel ? `派生自 ${item.originLabel}` : null,
          item.path,
        ].filter(Boolean).join(' · ')
      : item.path
    return (
      <Tooltip key={item.key} content={optionTip}>
        <div
          id={`${listboxId}-option-${index}`}
          role="option"
          tabIndex={-1}
          aria-selected={isSelected}
          aria-disabled={item.disabled || undefined}
          data-active={isActive ? 'true' : undefined}
          className="choice-picker-option workspace-picker-option"
          onMouseDown={(event) => event.preventDefault()}
          onPointerMove={() => {
            if (!item.disabled && activeKey !== item.key) setActiveKey(item.key)
          }}
          onClick={() => commit(item)}
        >
          <span className="choice-picker-option-icon" aria-hidden="true">
            {item.kind === 'branch' ? <GitBranch size={13} /> : <Folder size={13} />}
          </span>
          <span className="choice-picker-option-body">
            <span className="workspace-picker-option-main">
              <span className="workspace-picker-option-name">{item.name}</span>
              {item.kind === 'branch' && item.branchName ? (
                <span className="workspace-picker-option-branch mono">{item.branchName}</span>
              ) : null}
              {item.kind === 'main' && item.isDefault ? (
                <span className="workspace-picker-option-kind-tag">默认</span>
              ) : null}
            </span>
          </span>
          <span className="choice-picker-option-check" aria-hidden="true">
            {isSelected ? <Check size={14} /> : null}
          </span>
        </div>
      </Tooltip>
    )
  }

  const hasFooter = Boolean(onDeriveBranch || onCreateMain)

  return (
    <div
      ref={wrapperRef}
      className="choice-picker choice-picker-compact workspace-picker"
      data-compact-tier={compactTier}
    >
      <Tooltip content={triggerTooltip} disabled={isOpen}>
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
          data-placeholder={!selectedItem || undefined}
          onClick={() => (isOpen ? closeMenu(true) : openMenu())}
          onKeyDown={handleTriggerKeyDown}
        >
          <span className="choice-picker-trigger-icon" aria-hidden="true">
            {triggerIcon}
          </span>
          <span id={labelId} className="choice-picker-trigger-label">
            工作区
          </span>
          <span id={valueId} className={`choice-picker-trigger-value${!selectedItem ? ' is-placeholder' : ''}`}>
            {displayName}
          </span>
          <ChevronDown size={13} className="choice-picker-chevron" aria-hidden="true" />
        </button>
      </Tooltip>

      {isOpen && host
        ? createPortal(
            <div
              ref={popupRef}
              className="choice-picker-popover workspace-picker-popover"
              data-placement={position?.side}
              style={{
                position: 'fixed',
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                minWidth: Math.min(Math.max(position?.minWidth ?? 260, 260), position?.maxWidth ?? 360, 360),
                maxWidth: Math.min(position?.maxWidth ?? 360, 360),
                maxHeight: position?.maxHeight ?? 'calc(100dvh - 16px)',
                visibility: position ? 'visible' : 'hidden',
              }}
              onKeyDown={handlePopoverKeyDown}
            >
              <div className="choice-picker-header" aria-hidden="true">
                工作区
              </div>
              <div
                ref={listboxRef}
                id={listboxId}
                role="listbox"
                aria-label="工作区"
                aria-activedescendant={activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined}
                tabIndex={-1}
                className="choice-picker-listbox"
              >
                {orderedItems.length === 0 ? (
                  <div className="choice-picker-empty" role="status">
                    {loading ? '正在加载工作区…' : '暂无可用工作区'}
                  </div>
                ) : (
                  <>
                    {mainItems.length > 0 ? (
                      <div role="group" aria-label="主工作区">
                        <div className="workspace-picker-group-label" aria-hidden="true">
                          主工作区
                        </div>
                        {mainItems.map(renderOption)}
                      </div>
                    ) : null}
                    {branchItems.length > 0 ? (
                      <div role="group" aria-label="分支工作区">
                        <div className="workspace-picker-group-label" aria-hidden="true">
                          分支工作区
                        </div>
                        {branchItems.map((item, index) => renderOption(item, mainItems.length + index))}
                      </div>
                    ) : null}
                  </>
                )}
              </div>

              {hasFooter ? (
                <div className="workspace-picker-footer">
                  {onDeriveBranch ? (
                    <button
                      type="button"
                      className="workspace-picker-footer-btn"
                      disabled={deriveDisabled}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        closeMenu(false)
                        onDeriveBranch()
                      }}
                    >
                      <GitBranch size={13} aria-hidden="true" />
                      <span>+ 派生分支工作区…</span>
                    </button>
                  ) : null}
                  {onCreateMain ? (
                    <button
                      type="button"
                      className="workspace-picker-footer-btn"
                      disabled={createMainDisabled}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        closeMenu(false)
                        onCreateMain()
                      }}
                    >
                      <FolderPlus size={13} aria-hidden="true" />
                      <span>+ {createMainLabel}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>,
            host,
          )
        : null}
    </div>
  )
}
