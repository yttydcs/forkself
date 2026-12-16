import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Plus, Search, X } from 'lucide-react'
import { optionColorStyle } from './table-contract'
import type { TableColumn, TableRow } from './table-contract'
import type { CanvasRect } from './table-canvas-engine'

export type OverlayMoveDirection = 'down' | 'next' | 'prev' | 'none'

export function TableCellEditorOverlay({
  row,
  column,
  rect,
  initialDraft,
  selectAllOnMount = true,
  onDraftChange,
  onCommit,
  onCancel,
}: {
  row: TableRow
  column: TableColumn
  rect: CanvasRect
  initialDraft: string
  selectAllOnMount?: boolean
  onDraftChange: (next: string) => void
  onCommit: (draft: string, move: OverlayMoveDirection) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(initialDraft)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const committedRef = useRef(false)
  const composingRef = useRef(false)

  const useMultiline =
    column.type === 'long_text' ||
    ((column.type === 'primary_text' || column.type === 'text') && (draft.includes('\n') || draft.length > 36 || rect.height >= 52))

  useEffect(() => {
    setDraft(initialDraft)
  }, [row.id, column.id, initialDraft])

  useLayoutEffect(() => {
    const el = useMultiline ? textareaRef.current : inputRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    if (selectAllOnMount) {
      try {
        el.setSelectionRange(0, el.value.length)
      } catch {
        // number/date inputs do not support setSelectionRange in all browsers
      }
    } else {
      try {
        const len = el.value.length
        el.setSelectionRange(len, len)
      } catch {
        // ignore
      }
    }
  }, [row.id, column.id, useMultiline, selectAllOnMount])

  useLayoutEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = '0px'
    const nextH = Math.max(rect.height - 4, Math.min(220, ta.scrollHeight))
    ta.style.height = `${nextH}px`
  }, [draft, rect.height, useMultiline])

  function finishCommit(move: OverlayMoveDirection) {
    if (committedRef.current) return
    committedRef.current = true
    onCommit(draft, move)
  }

  function handleCancel() {
    if (committedRef.current) return
    committedRef.current = true
    onCancel()
  }

  const inputType =
    column.type === 'number'
      ? 'number'
      : column.type === 'date'
        ? 'date'
        : column.type === 'datetime'
          ? 'datetime-local'
          : column.type === 'email'
            ? 'email'
            : column.type === 'url'
              ? 'url'
              : 'text'

  const isPrimary = column.type === 'primary_text'
  const isNumber = column.type === 'number'

  return (
    <div
      className={`data-table-editor-overlay${useMultiline ? ' is-multiline' : ''}${isPrimary ? ' is-primary' : ''}${isNumber ? ' is-number' : ''}`}
      style={{
        left: Math.round(rect.x),
        top: Math.round(rect.y),
        width: Math.max(88, Math.round(rect.width)),
        minHeight: Math.round(rect.height),
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {useMultiline ? (
        <textarea
          ref={textareaRef}
          className="data-table-overlay-input data-table-overlay-textarea"
          aria-label={`编辑 ${column.name}`}
          rows={1}
          value={draft}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onChange={(event) => {
            const val = event.target.value
            setDraft(val)
            onDraftChange(val)
          }}
          onBlur={() => finishCommit('none')}
          onKeyDown={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              handleCancel()
            } else if (event.key === 'Tab') {
              event.preventDefault()
              event.stopPropagation()
              finishCommit(event.shiftKey ? 'prev' : 'next')
            } else if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              event.stopPropagation()
              finishCommit('down')
            }
          }}
        />
      ) : (
        <input
          ref={inputRef}
          className="data-table-overlay-input"
          aria-label={`编辑 ${column.name}`}
          type={inputType}
          step={isNumber ? 'any' : undefined}
          value={draft}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onChange={(event) => {
            const val = event.target.value
            setDraft(val)
            onDraftChange(val)
          }}
          onBlur={() => finishCommit('none')}
          onKeyDown={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              handleCancel()
            } else if (event.key === 'Tab') {
              event.preventDefault()
              event.stopPropagation()
              finishCommit(event.shiftKey ? 'prev' : 'next')
            } else if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              finishCommit('down')
            }
          }}
        />
      )}
    </div>
  )
}

export function TableSelectCapsuleOverlay({
  row,
  column,
  rect,
  viewportWidth,
  viewportHeight,
  onCommitSingle,
  onCommitMulti,
  onClose,
}: {
  row: TableRow
  column: TableColumn
  rect: CanvasRect
  viewportWidth: number
  viewportHeight: number
  onCommitSingle: (nextOptionId: string | null, move: OverlayMoveDirection) => void
  onCommitMulti: (nextOptionIds: string[], move: OverlayMoveDirection) => void
  onClose: () => void
}) {
  const isMulti = column.type === 'multi_select'
  const options = useMemo(() => column.config.options ?? [], [column.config.options])
  const initialSingle = typeof row.cells[column.id] === 'string' ? String(row.cells[column.id]) : ''
  const initialMulti = useMemo(
    () => (Array.isArray(row.cells[column.id]) ? (row.cells[column.id] as unknown[]).map(String) : []),
    [row.cells, column.id],
  )

  const [selectedSet, setSelectedSet] = useState<Set<string>>(() => new Set(initialMulti))
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const dirtyMultiRef = useRef(false)

  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true })
  }, [])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((opt) => opt.label.toLowerCase().includes(q) || opt.id.toLowerCase().includes(q))
  }, [options, query])

  const trimmedQuery = query.trim()
  const canAutoCreate =
    Boolean(column.config.allowAutoCreate) &&
    trimmedQuery.length > 0 &&
    !options.some((o) => o.label.toLowerCase() === trimmedQuery.toLowerCase())

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  // Close & commit multi-select when clicking outside
  useEffect(() => {
    const onPointerDownDoc = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        if (isMulti && dirtyMultiRef.current) {
          onCommitMulti([...selectedSet], 'none')
        } else {
          onClose()
        }
      }
    }
    window.addEventListener('pointerdown', onPointerDownDoc, true)
    return () => window.removeEventListener('pointerdown', onPointerDownDoc, true)
  }, [isMulti, selectedSet, onCommitMulti, onClose])

  function toggleMultiValue(val: string) {
    dirtyMultiRef.current = true
    setSelectedSet((prev) => {
      const next = new Set(prev)
      if (next.has(val)) next.delete(val)
      else next.add(val)
      return next
    })
  }

  const popoverWidth = Math.max(Math.round(rect.width), 216)
  const popLeft = Math.max(4, Math.min(Math.round(rect.x), Math.max(4, viewportWidth - popoverWidth - 6)))
  const openAbove = rect.y + rect.height + 220 > viewportHeight && rect.y > 180

  const activePills = isMulti
    ? [...selectedSet]
    : initialSingle
      ? [initialSingle]
      : []

  return (
    <div
      ref={containerRef}
      className="data-table-select-overlay-host"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Single-layer active cell frame displaying live pills */}
      <div
        className="data-table-editor-overlay data-table-editor-overlay-pills"
        style={{
          left: Math.round(rect.x),
          top: Math.round(rect.y),
          width: Math.round(rect.width),
          minHeight: Math.round(rect.height),
        }}
      >
        <div className="data-table-overlay-pill-strip">
          {activePills.length === 0 ? (
            <span className="data-table-overlay-placeholder">选择选项…</span>
          ) : (
            activePills.map((id) => {
              const opt = options.find((o) => o.id === id || o.label === id)
              const style = optionColorStyle(opt?.color)
              return (
                <span
                  key={id}
                  className="data-table-pill"
                  style={{ background: style.bg, borderColor: style.border, color: style.fg }}
                >
                  <span>{opt?.label ?? id}</span>
                  {isMulti ? (
                    <button
                      type="button"
                      className="data-table-pill-remove"
                      aria-label={`移除 ${opt?.label ?? id}`}
                      onClick={() => toggleMultiValue(id)}
                    >
                      <X size={10} />
                    </button>
                  ) : null}
                </span>
              )
            })
          )}
        </div>
      </div>

      {/* Seamless floating capsule option menu */}
      <div
        className="data-table-select-popover"
        role="listbox"
        aria-label={`编辑 ${column.name}`}
        style={{
          left: popLeft,
          ...(openAbove
            ? { bottom: Math.max(4, Math.round(viewportHeight - rect.y + 3)) }
            : { top: Math.round(rect.y + rect.height + 3) }),
          width: popoverWidth,
        }}
      >
        <div className="data-table-select-search">
          <Search size={12} aria-hidden="true" />
          <input
            ref={searchRef}
            aria-label={`搜索 ${column.name} 选项`}
            placeholder={canAutoCreate ? '搜索或输入新选项…' : '搜索选项…'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => {
              const totalChoices = filtered.length + (canAutoCreate ? 1 : 0)
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                if (isMulti && dirtyMultiRef.current) {
                  onCommitMulti([...selectedSet], 'none')
                } else {
                  onClose()
                }
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (totalChoices > 0) setActiveIndex((i) => (i + 1) % totalChoices)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (totalChoices > 0) setActiveIndex((i) => (i - 1 + totalChoices) % totalChoices)
              } else if (event.key === 'Tab') {
                event.preventDefault()
                const dir: OverlayMoveDirection = event.shiftKey ? 'prev' : 'next'
                if (isMulti) {
                  onCommitMulti([...selectedSet], dir)
                } else {
                  onClose()
                }
              } else if (event.key === 'Enter') {
                event.preventDefault()
                if (activeIndex < filtered.length) {
                  const chosen = filtered[activeIndex]!
                  if (isMulti) {
                    toggleMultiValue(chosen.id)
                  } else {
                    onCommitSingle(chosen.id, 'down')
                  }
                } else if (canAutoCreate) {
                  if (isMulti) {
                    toggleMultiValue(trimmedQuery)
                    setQuery('')
                  } else {
                    onCommitSingle(trimmedQuery, 'down')
                  }
                } else if (isMulti) {
                  onCommitMulti([...selectedSet], 'down')
                }
              } else if (event.key === 'Backspace' && !query && isMulti && selectedSet.size > 0) {
                const arr = [...selectedSet]
                toggleMultiValue(arr[arr.length - 1]!)
              }
            }}
          />
          {!isMulti && initialSingle ? (
            <button
              type="button"
              className="data-table-select-clear-btn"
              aria-label={`清空 ${column.name}`}
              onClick={() => onCommitSingle(null, 'none')}
            >
              清空
            </button>
          ) : null}
        </div>

        <div className="data-table-select-options">
          {filtered.length === 0 && !canAutoCreate ? (
            <div className="data-table-select-empty">无匹配选项</div>
          ) : (
            filtered.map((opt, idx) => {
              const checked = isMulti ? selectedSet.has(opt.id) : initialSingle === opt.id
              const style = optionColorStyle(opt.color)
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  className={`data-table-select-option${idx === activeIndex ? ' is-highlighted' : ''}${checked ? ' is-selected' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    if (isMulti) {
                      toggleMultiValue(opt.id)
                    } else {
                      onCommitSingle(opt.id, 'none')
                    }
                  }}
                >
                  <span
                    className="data-table-pill"
                    style={{ background: style.bg, borderColor: style.border, color: style.fg }}
                  >
                    {opt.label}
                  </span>
                  {checked ? <Check size={13} className="data-table-select-check" aria-hidden="true" /> : null}
                </button>
              )
            })
          )}

          {canAutoCreate ? (
            <button
              type="button"
              role="option"
              aria-selected={false}
              className={`data-table-select-option${activeIndex === filtered.length ? ' is-highlighted' : ''}`}
              onClick={() => {
                if (isMulti) {
                  toggleMultiValue(trimmedQuery)
                  setQuery('')
                } else {
                  onCommitSingle(trimmedQuery, 'none')
                }
              }}
            >
              <Plus size={12} aria-hidden="true" />
              <span>创建选项「{trimmedQuery}」</span>
            </button>
          ) : null}
        </div>

        {isMulti ? (
          <div className="data-table-select-foot">
            <span>已选 {selectedSet.size} 项</span>
            <button
              type="button"
              className="data-table-select-done-btn"
              onClick={() => onCommitMulti([...selectedSet], 'none')}
            >
              完成
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export type TableContextMenuEntry =
  | { kind: 'divider'; id: string }
  | {
      kind?: 'item'
      id: string
      label: string
      icon?: ReactNode
      shortcut?: string
      danger?: boolean
      disabled?: boolean
      onSelect: () => void
    }

export function TableContextMenu({
  clientX,
  clientY,
  headerLabel,
  entries,
  onClose,
}: {
  clientX: number
  clientY: number
  headerLabel?: string
  entries: readonly TableContextMenuEntry[]
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: clientX, top: clientY })
  const actionableIndices = useMemo(() => {
    const list: number[] = []
    entries.forEach((entry, idx) => {
      if (entry.kind !== 'divider' && !entry.disabled) list.push(idx)
    })
    return list
  }, [entries])
  const [activeIdx, setActiveIdx] = useState<number>(() => actionableIndices[0] ?? -1)

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const nextLeft = Math.max(8, Math.min(clientX, vw - rect.width - 8))
    const nextTop = Math.max(8, Math.min(clientY, vh - rect.height - 8))
    setCoords({ left: nextLeft, top: nextTop })
    el.focus({ preventScroll: true })
  }, [clientX, clientY, entries.length])

  useEffect(() => {
    const onPointerDown = (ev: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        onClose()
      }
    }
    const onScroll = () => onClose()
    const onBlurWindow = () => onClose()
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', onBlurWindow)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', onBlurWindow)
    }
  }, [onClose])

  if (typeof document === 'undefined' || entries.length === 0) return null

  return createPortal(
    <div
      ref={menuRef}
      className="data-table-context-menu"
      role="menu"
      tabIndex={-1}
      aria-label={headerLabel ? `${headerLabel} 快捷菜单` : '表格快捷菜单'}
      style={{
        left: Math.round(coords.left),
        top: Math.round(coords.top),
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
          return
        }
        if (e.key === 'ArrowDown' && actionableIndices.length > 0) {
          e.preventDefault()
          const curPos = actionableIndices.indexOf(activeIdx)
          const nextPos = curPos < 0 ? 0 : (curPos + 1) % actionableIndices.length
          setActiveIdx(actionableIndices[nextPos]!)
          return
        }
        if (e.key === 'ArrowUp' && actionableIndices.length > 0) {
          e.preventDefault()
          const curPos = actionableIndices.indexOf(activeIdx)
          const nextPos = curPos <= 0 ? actionableIndices.length - 1 : curPos - 1
          setActiveIdx(actionableIndices[nextPos]!)
          return
        }
        if (e.key === 'Enter' && activeIdx >= 0) {
          const entry = entries[activeIdx]
          if (entry && entry.kind !== 'divider' && !entry.disabled) {
            e.preventDefault()
            onClose()
            entry.onSelect()
          }
        }
      }}
    >
      {headerLabel ? <div className="data-table-context-menu-head">{headerLabel}</div> : null}
      {entries.map((entry, idx) => {
        if (entry.kind === 'divider') {
          return <div key={entry.id} className="data-table-context-menu-divider" role="separator" />
        }
        const highlighted = idx === activeIdx
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={`data-table-context-menu-item${entry.danger ? ' is-danger' : ''}${highlighted ? ' is-highlighted' : ''}`}
            onPointerEnter={() => {
              if (!entry.disabled) setActiveIdx(idx)
            }}
            onClick={() => {
              if (entry.disabled) return
              onClose()
              entry.onSelect()
            }}
          >
            {entry.icon ? <span className="data-table-context-menu-icon">{entry.icon}</span> : null}
            <span className="data-table-context-menu-label">{entry.label}</span>
            {entry.shortcut ? <span className="data-table-context-menu-shortcut">{entry.shortcut}</span> : null}
          </button>
        )
      })}
    </div>,
    document.body,
  )
}
