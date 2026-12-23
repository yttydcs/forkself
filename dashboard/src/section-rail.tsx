import { useEffect, useRef, useState } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEventHandler,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from 'react'
import { PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react'
import { Button } from './ui'

export const RAIL_MIN_WIDTH = 220
export const RAIL_MAX_WIDTH = 420
export const RAIL_DEFAULT_WIDTH = 280
const RAIL_WIDTH_STORAGE_KEY = 'ai-builder:rail-width'

function clampRailWidth(value: number): number {
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, Math.round(value)))
}

export function readStoredRailWidth(): number {
  try {
    const raw = window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY)
    if (!raw) return RAIL_DEFAULT_WIDTH
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampRailWidth(parsed) : RAIL_DEFAULT_WIDTH
  } catch {
    return RAIL_DEFAULT_WIDTH
  }
}

function saveRailWidth(width: number): void {
  try {
    window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, String(clampRailWidth(width)))
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

let currentRailWidth: number | null = null
const railWidthListeners = new Set<(width: number) => void>()

function setSharedRailWidth(next: number): number {
  const clamped = clampRailWidth(next)
  currentRailWidth = clamped
  for (const listener of railWidthListeners) listener(clamped)
  return clamped
}

export function useRailResize(collapsed: boolean, controlled?: { width: number; onChange: (width: number) => void }) {
  const shared = !controlled
  const [localWidth, setRailWidth] = useState<number>(() => {
    if (controlled) return controlled.width
    if (railWidthListeners.size === 0 || currentRailWidth === null) {
      currentRailWidth = readStoredRailWidth()
    }
    return currentRailWidth
  })
  const [resizing, setResizing] = useState(false)
  const railWidth = controlled && !resizing ? controlled.width : localWidth
  const resizeCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!shared) return () => resizeCleanupRef.current?.()
    railWidthListeners.add(setRailWidth)
    if (currentRailWidth !== null) setRailWidth(currentRailWidth)
    return () => {
      railWidthListeners.delete(setRailWidth)
      if (railWidthListeners.size === 0) currentRailWidth = null
      resizeCleanupRef.current?.()
    }
  }, [shared])

  function commitRailWidth(next: number) {
    if (controlled) controlled.onChange(clampRailWidth(next))
    else saveRailWidth(setSharedRailWidth(next))
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (collapsed || event.button !== 0) return
    event.preventDefault()
    resizeCleanupRef.current?.()
    const handle = event.currentTarget
    const pointerId = event.pointerId
    handle.setPointerCapture?.(pointerId)
    const startX = event.clientX
    const startWidth = railWidth
    let latestWidth = startWidth
    if (controlled) setRailWidth(startWidth)
    setResizing(true)

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      latestWidth = clampRailWidth(startWidth + (moveEvent.clientX - startX))
      if (controlled) setRailWidth(latestWidth)
      else setSharedRailWidth(latestWidth)
    }

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      resizeCleanupRef.current = null
    }

    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
      cleanup()
      setResizing(false)
      if (!controlled) saveRailWidth(latestWidth)
      else if (endEvent.type === 'pointerup' && latestWidth !== startWidth) controlled.onChange(latestWidth)
    }

    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  function handleResizerKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      commitRailWidth(railWidth - 16)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      commitRailWidth(railWidth + 16)
    } else if (event.key === 'Home') {
      event.preventDefault()
      commitRailWidth(RAIL_MIN_WIDTH)
    } else if (event.key === 'End') {
      event.preventDefault()
      commitRailWidth(RAIL_MAX_WIDTH)
    }
  }

  return { railWidth, resizing, commitRailWidth, startResize, handleResizerKeyDown }
}

export type RailSearchProps = {
  ariaLabel: string
  placeholder: string
  value: string
  onChange: (value: string) => void
  clearLabel?: string
  inputRef?: RefObject<HTMLInputElement | null>
  disabled?: boolean
}

export function RailSearch({
  ariaLabel,
  placeholder,
  value,
  onChange,
  clearLabel = '清空搜索',
  inputRef,
  disabled = false,
}: RailSearchProps) {
  const localRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)
  const resolvedRef = inputRef ?? localRef

  function clear() {
    onChange('')
    resolvedRef.current?.focus({ preventScroll: true })
  }

  return (
    <div className="rail-search">
      <Search size={14} aria-hidden="true" />
      <input
        ref={resolvedRef}
        type="text"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
        onKeyDown={(event) => {
          if (composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'Escape' && value.length > 0) {
            event.preventDefault()
            event.stopPropagation()
            clear()
          }
        }}
      />
      {value.length > 0 ? (
        <button
          type="button"
          className="rail-search-clear"
          aria-label={clearLabel}
          disabled={disabled}
          onClick={clear}
        >
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  )
}

export type SectionRailProps = {
  ariaLabel: string
  mobile?: boolean
  collapsed?: boolean
  onToggleCollapse?: () => void
  collapseLabel?: { expand: string; collapse: string }
  header?: ReactNode
  collapsedContent?: ReactNode
  children: ReactNode
  className?: string
  onClick?: MouseEventHandler<HTMLElement>
  onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void
}

export function SectionRail({
  ariaLabel,
  mobile = false,
  collapsed = false,
  onToggleCollapse,
  collapseLabel,
  header,
  collapsedContent,
  children,
  className = '',
  onClick,
  onKeyDown,
}: SectionRailProps) {
  const { railWidth, resizing, commitRailWidth, startResize, handleResizerKeyDown } = useRailResize(mobile || collapsed)

  if (mobile) {
    return (
      <aside
        className={`section-context context-drawer${className ? ` ${className}` : ''}`}
        aria-label={ariaLabel}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        {header ? <div className="rail-global-actions">{header}</div> : null}
        <div className="rail-resources">{children}</div>
      </aside>
    )
  }

  const expandLabel = collapseLabel?.expand ?? `展开${ariaLabel}`
  const collapseText = collapseLabel?.collapse ?? `收起${ariaLabel}`

  return (
    <aside
      className={`workspace-rail section-rail${collapsed ? ' rail-collapsed' : ''}${resizing ? ' is-resizing' : ''}${className ? ` ${className}` : ''}`}
      style={!collapsed ? ({ '--rail-width': `${railWidth}px` } as CSSProperties) : undefined}
      aria-label={ariaLabel}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {collapsed ? (
        <div className="rail-resources">{collapsedContent}</div>
      ) : (
        <>
          {header ? <div className="rail-global-actions">{header}</div> : null}
          <div className="rail-resources">{children}</div>
        </>
      )}

      {onToggleCollapse ? (
        <footer className="rail-account">
          <Button
            variant="quiet"
            className="icon-button rail-collapse"
            aria-label={collapsed ? expandLabel : collapseText}
            onClick={onToggleCollapse}
          >
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </Button>
        </footer>
      ) : null}

      {onToggleCollapse && !collapsed ? (
        <div
          className={`rail-resizer${resizing ? ' is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={`调整${ariaLabel}宽度`}
          aria-valuenow={railWidth}
          aria-valuemin={RAIL_MIN_WIDTH}
          aria-valuemax={RAIL_MAX_WIDTH}
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={() => commitRailWidth(RAIL_DEFAULT_WIDTH)}
          onKeyDown={handleResizerKeyDown}
        />
      ) : null}
    </aside>
  )
}
