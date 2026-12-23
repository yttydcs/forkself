import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useToast } from './toast'
import { Tooltip } from './ui'
import { errorMessage } from './use-platform'
import './inline-title-editor.css'

export const SESSION_TITLE_MAX_BYTES = 256

const utf8Encoder = new TextEncoder()
const DISALLOWED_TITLE_CHARS = /[\p{Cc}\p{Cs}\u2028\u2029]/u

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length
}

export function validateSessionTitle(raw: string): { ok: true; title: string } | { ok: false; message: string } {
  const title = raw.trim()
  if (!title) {
    return { ok: false, message: '会话标题不能为空。' }
  }
  if (DISALLOWED_TITLE_CHARS.test(title)) {
    return { ok: false, message: '会话标题不能包含换行或控制字符。' }
  }
  if (utf8ByteLength(title) > SESSION_TITLE_MAX_BYTES) {
    return { ok: false, message: `会话标题最多 ${SESSION_TITLE_MAX_BYTES} 字节，请精简后再试。` }
  }
  return { ok: true, title }
}

export function isImeKeyEvent(
  event: ReactKeyboardEvent<HTMLElement>,
  composing: boolean,
): boolean {
  return composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
}

export type EditableSessionTitleProps = {
  sessionId: string
  title: string
  showTitle: boolean
  editable: boolean
  onRename?: (title: string) => Promise<void>
}

export function EditableSessionTitle({
  sessionId,
  title,
  showTitle,
  editable,
  onRename,
}: EditableSessionTitleProps) {
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(title)
  const [saving, setSaving] = useState(false)
  const composingRef = useRef(false)
  const settledRef = useRef(false)
  const requestGenRef = useRef(0)
  const mountedRef = useRef(true)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Reset editing state cleanly if session changes or editing becomes disallowed.
  useEffect(() => {
    requestGenRef.current += 1
    settledRef.current = true
    composingRef.current = false
    setEditing(false)
    setSaving(false)
  }, [sessionId, editable, showTitle])

  if (!showTitle) {
    return <h2 className="sr-only">{title}</h2>
  }

  if (!editable || !onRename) {
    return <h2>{title}</h2>
  }

  function startEditing() {
    if (saving) return
    settledRef.current = false
    composingRef.current = false
    setDraft(title)
    setEditing(true)
  }

  function cancelEditing() {
    settledRef.current = true
    composingRef.current = false
    setDraft(title)
    setEditing(false)
  }

  async function commitEditing(raw: string, trigger: 'enter' | 'blur') {
    if (settledRef.current || saving) return
    const check = validateSessionTitle(raw)
    if (!check.ok) {
      toast.warning(check.message)
      if (trigger === 'blur') {
        cancelEditing()
      } else {
        inputRef.current?.focus()
      }
      return
    }
    if (check.title === title.trim()) {
      settledRef.current = true
      setEditing(false)
      return
    }
    settledRef.current = true
    setSaving(true)
    const gen = ++requestGenRef.current
    try {
      await onRename!(check.title)
      if (!mountedRef.current || requestGenRef.current !== gen) return
      setSaving(false)
      setEditing(false)
    } catch (error) {
      if (!mountedRef.current || requestGenRef.current !== gen) return
      setSaving(false)
      setEditing(false)
      toast.error(errorMessage(error))
    }
  }

  if (editing) {
    const sizerText = draft || title || ' '
    return (
      <span
        className="inline-title-editor conversation-title-editor"
        data-saving={saving || undefined}
      >
        <span className="inline-title-sizer" aria-hidden="true">
          {sizerText}
        </span>
        <input
          ref={inputRef}
          type="text"
          className="inline-title-input conversation-title-input"
          aria-label="会话标题"
          value={draft}
          disabled={saving}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onBlur={(event) => {
            if (settledRef.current || saving) return
            void commitEditing(event.currentTarget.value, 'blur')
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (isImeKeyEvent(event, composingRef.current)) return
            if (event.key === 'Escape') {
              event.preventDefault()
              cancelEditing()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              void commitEditing(event.currentTarget.value, 'enter')
            }
          }}
        />
      </span>
    )
  }

  const tooltipContent = title ? `${title} · 双击重命名` : '双击重命名'
  return (
    <Tooltip content={tooltipContent} side="below" align="start">
      <h2
        className="conversation-title-editable"
        onDoubleClick={(event) => {
          event.preventDefault()
          startEditing()
        }}
      >
        {title}
      </h2>
    </Tooltip>
  )
}

export type InlineTabTitleInputProps = {
  initialValue: string
  ariaLabel: string
  placeholder?: string
  onCommit: (value: string, restoreFocus: boolean) => boolean
  onCancel: (restoreFocus: boolean) => void
}

export function InlineTabTitleInput({
  initialValue,
  ariaLabel,
  placeholder = '清空恢复默认',
  onCommit,
  onCancel,
}: InlineTabTitleInputProps) {
  const [value, setValue] = useState(initialValue)
  const composingRef = useRef(false)
  const settledRef = useRef(false)

  return (
    <input
      type="text"
      className="workspace-tab-name"
      aria-label={ariaLabel}
      placeholder={placeholder}
      autoFocus
      value={value}
      onChange={(event) => setValue(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
      onBlur={(event) => {
        if (settledRef.current) return
        settledRef.current = true
        onCommit(event.currentTarget.value, false)
      }}
      onDragStart={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (isImeKeyEvent(event, composingRef.current)) return
        if (event.key === 'Escape') {
          event.preventDefault()
          settledRef.current = true
          onCancel(true)
        } else if (event.key === 'Enter') {
          event.preventDefault()
          const accepted = onCommit(event.currentTarget.value, true)
          if (accepted) {
            settledRef.current = true
          }
        }
      }}
    />
  )
}
