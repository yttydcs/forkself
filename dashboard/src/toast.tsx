import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, CircleAlert, Info, X } from 'lucide-react'
import { Button } from './ui'
import './toast.css'

export type ToastTone = 'success' | 'error' | 'warning' | 'info'

export type ToastAction = {
  label: string
  onClick: () => void
}

export type ToastInput = {
  tone: ToastTone
  message: string
  duration?: number
  action?: ToastAction
  dismissLabel?: string
  id?: string
}

export type ToastApi = {
  push: (input: ToastInput) => string
  success: (message: string, options?: Omit<ToastInput, 'tone' | 'message'>) => string
  error: (message: string, options?: Omit<ToastInput, 'tone' | 'message'>) => string
  warning: (message: string, options?: Omit<ToastInput, 'tone' | 'message'>) => string
  info: (message: string, options?: Omit<ToastInput, 'tone' | 'message'>) => string
  dismiss: (id: string) => void
  clear: () => void
}

type ToastEntry = {
  id: string
  tone: ToastTone
  message: string
  duration: number
  action?: ToastAction
  dismissLabel?: string
  revision: number
}

const DEFAULT_DURATIONS: Record<ToastTone, number> = {
  success: 4000,
  info: 4000,
  warning: 5000,
  error: 6500,
}

const MAX_VISIBLE_TOASTS = 4

const ToastContext = createContext<ToastApi | null>(null)

const FALLBACK_TOAST: ToastApi = {
  push: () => '',
  success: () => '',
  error: () => '',
  warning: () => '',
  info: () => '',
  dismiss: () => {},
  clear: () => {},
}

function defaultDuration(tone: ToastTone, duration?: number, hasAction?: boolean): number {
  if (duration !== undefined) {
    if (!Number.isFinite(duration) || duration < 0 || duration > 2_147_483_647) {
      throw new RangeError('Toast duration must be a finite, nonnegative timeout in milliseconds.')
    }
    return duration
  }
  if (tone === 'error' && hasAction) return 9000
  return DEFAULT_DURATIONS[tone]
}

function resolvePortalHost(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const openDialogs = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].filter((dialog) => dialog.isConnected)
  return openDialogs.at(-1) ?? document.body
}

function isHostValid(candidate: HTMLElement | null): candidate is HTMLElement {
  if (!candidate || !candidate.isConnected) return false
  if (candidate === document.body) return true
  return candidate.tagName === 'DIALOG' && candidate.hasAttribute('open')
}

export function ToastProvider({ children, resetKey }: { children: ReactNode; resetKey?: string }) {
  const [items, setItems] = useState<ToastEntry[]>([])
  const [host, setHost] = useState<HTMLElement | null>(() => resolvePortalHost())
  const seqRef = useRef(0)

  useEffect(() => {
    setItems([])
  }, [resetKey])

  useLayoutEffect(() => {
    const syncHost = () => {
      const next = resolvePortalHost()
      setHost((current) => (current === next ? current : next))
    }
    syncHost()
    if (typeof MutationObserver === 'undefined' || !document.body) return
    const observer = new MutationObserver(syncHost)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    return () => observer.disconnect()
  }, [])

  const dismiss = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id))
  }, [])

  const clear = useCallback(() => {
    setItems([])
  }, [])

  const push = useCallback((input: ToastInput) => {
    const text = input.message.trim()
    if (!text) return ''
    const nextHost = resolvePortalHost()
    setHost((current) => (current === nextHost ? current : nextHost))
    const duration = defaultDuration(input.tone, input.duration, Boolean(input.action))
    const generatedId = input.id ?? `toast-${++seqRef.current}`
    let resolvedId = generatedId

    setItems((current) => {
      const existing = current.find(
        (item) => (input.id ? item.id === input.id : item.tone === input.tone && item.message === text),
      )
      if (existing) {
        resolvedId = existing.id
        const updated: ToastEntry = {
          ...existing,
          message: text,
          tone: input.tone,
          duration,
          action: input.action,
          dismissLabel: input.dismissLabel,
          revision: existing.revision + 1,
        }
        return [...current.filter((item) => item.id !== existing.id), updated].slice(-MAX_VISIBLE_TOASTS)
      }
      const next: ToastEntry = {
        id: generatedId,
        tone: input.tone,
        message: text,
        duration,
        action: input.action,
        dismissLabel: input.dismissLabel,
        revision: 1,
      }
      return [...current, next].slice(-MAX_VISIBLE_TOASTS)
    })

    return resolvedId
  }, [])

  const api = useMemo<ToastApi>(() => ({
    push,
    success: (message, options) => push({ ...options, tone: 'success', message }),
    error: (message, options) => push({ ...options, tone: 'error', message }),
    warning: (message, options) => push({ ...options, tone: 'warning', message }),
    info: (message, options) => push({ ...options, tone: 'info', message }),
    dismiss,
    clear,
  }), [push, dismiss, clear])

  useLayoutEffect(() => {
    if (items.length === 0) return
    const next = resolvePortalHost()
    setHost((current) => (current === next ? current : next))
  })

  const activeHost = isHostValid(host) ? host : resolvePortalHost()

  return (
    <ToastContext.Provider value={api}>
      {children}
      {activeHost && items.length > 0
        ? createPortal(
            <div className="toast-viewport" aria-label="消息通知">
              {items.map((item) => (
                <ToastItem key={item.id} item={item} onDismiss={dismiss} />
              ))}
            </div>,
            activeHost,
          )
        : null}
    </ToastContext.Provider>
  )
}

export function EnsureToastProvider({ children }: { children: ReactNode }) {
  const existing = useContext(ToastContext)
  if (existing) return <>{children}</>
  return <ToastProvider>{children}</ToastProvider>
}

export function useToast(): ToastApi {
  return useContext(ToastContext) ?? FALLBACK_TOAST
}

function ToastItem({ item, onDismiss }: { item: ToastEntry; onDismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false)
  const remainingRef = useRef(item.duration)
  const startedAtRef = useRef(0)

  useEffect(() => {
    remainingRef.current = item.duration
  }, [item.duration, item.revision])

  useEffect(() => {
    if (item.duration === 0 || paused) return
    const wait = Math.max(0, remainingRef.current)
    startedAtRef.current = Date.now()
    const timer = window.setTimeout(() => onDismiss(item.id), wait)
    return () => {
      window.clearTimeout(timer)
      const elapsed = Date.now() - startedAtRef.current
      remainingRef.current = Math.max(0, remainingRef.current - elapsed)
    }
  }, [item.id, item.duration, item.revision, paused, onDismiss])

  const Icon = item.tone === 'success'
    ? Check
    : item.tone === 'error'
      ? CircleAlert
      : item.tone === 'warning'
        ? AlertTriangle
        : Info

  const isAssertive = item.tone === 'error'

  return (
    <div
      className={`toast-item toast-${item.tone}`}
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false)
      }}
    >
      <span className="toast-icon" aria-hidden="true">
        <Icon size={15} />
      </span>
      <span className="toast-message">{item.message}</span>
      {item.action ? (
        <Button
          variant="quiet"
          size="sm"
          className="toast-action"
          onClick={() => {
            const act = item.action
            onDismiss(item.id)
            act?.onClick()
          }}
        >
          {item.action.label}
        </Button>
      ) : null}
      <Button
        variant="quiet"
        size={item.dismissLabel ? 'sm' : undefined}
        className={item.dismissLabel ? 'toast-action' : 'toast-close'}
        aria-label={item.dismissLabel || '关闭通知'}
        onClick={() => onDismiss(item.id)}
      >
        {item.dismissLabel || <X size={15} aria-hidden="true" />}
      </Button>
    </div>
  )
}
