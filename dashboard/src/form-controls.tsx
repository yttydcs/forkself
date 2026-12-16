import { useId, useRef, useState } from 'react'
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CircleHelp } from 'lucide-react'
import { useFloatingPosition } from './ui'
import './form-controls.css'

type FormFieldProps = {
  label?: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  action?: ReactNode
  htmlFor?: string
  labelId?: string
  hintId?: string
  className?: string
  children: ReactNode
}

export function FieldHelpTooltip({ content, label = '查看说明' }: { content: ReactNode; label?: string }) {
  const tooltipId = useId()
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const open = (hovered || focused) && !dismissed
  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef: tooltipRef,
    wrapperRef,
    align: 'center',
    preferredSide: 'above',
    onClose: () => setDismissed(true),
  })

  function show() {
    setDismissed(false)
    prepareHost()
  }

  return (
    <span
      ref={wrapperRef}
      className="form-field-help"
      onMouseEnter={() => { setHovered(true); show() }}
      onMouseLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !tooltipRef.current?.contains(event.relatedTarget)) {
          setHovered(false)
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="form-field-help-trigger"
        aria-label={label}
        aria-describedby={open ? tooltipId : undefined}
        onFocus={() => { setFocused(true); show() }}
        onBlur={() => setFocused(false)}
        onClick={event => {
          event.preventDefault()
          if (open) {
            setDismissed(true)
          } else {
            setFocused(true)
            show()
          }
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            setDismissed(true)
          }
        }}
      >
        <CircleHelp size={13} aria-hidden="true" />
      </button>
      {open && host
        ? createPortal(
            <div
              ref={tooltipRef}
              id={tooltipId}
              role="tooltip"
              className="form-field-tooltip"
              data-placement={position?.side}
              style={{
                position: 'fixed',
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                maxWidth: Math.min(position?.maxWidth ?? 280, 280),
                visibility: position ? 'visible' : 'hidden',
              }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={event => {
                if (!(event.relatedTarget instanceof Node) || !wrapperRef.current?.contains(event.relatedTarget)) {
                  setHovered(false)
                }
              }}
            >
              {content}
            </div>,
            host,
          )
        : null}
    </span>
  )
}

export function FormField({
  label,
  hint,
  error,
  required = false,
  action,
  htmlFor,
  labelId,
  hintId,
  className = '',
  children,
}: FormFieldProps) {
  const hasHeader = label != null || action != null
  const labelNode = label != null ? (
    <div className="form-field-label-group">
      {htmlFor ? (
        <label className="form-field-label" id={labelId} htmlFor={htmlFor}>
          <span className="form-field-label-text" data-required={required ? 'true' : undefined}>
            {label}
          </span>
        </label>
      ) : (
        <span className="form-field-label" id={labelId}>
          <span className="form-field-label-text" data-required={required ? 'true' : undefined}>
            {label}
          </span>
        </span>
      )}
      {hint != null ? <FieldHelpTooltip content={hint} /> : null}
    </div>
  ) : null

  return (
    <div className={`form-field${error ? ' form-field-invalid' : ''}${className ? ` ${className}` : ''}`}>
      {hasHeader ? (
        <div className="form-field-header">
          {labelNode}
          {action ? <span className="form-field-action">{action}</span> : null}
        </div>
      ) : null}
      {children}
      {error != null ? <span className="form-field-error" role="alert">{error}</span> : null}
      {hint != null && label != null && hintId ? (
        <span className="sr-only" id={hintId}>{hint}</span>
      ) : null}
      {hint != null && label == null ? <span className="form-field-hint" id={hintId}>{hint}</span> : null}
    </div>
  )
}

export type ToggleControlProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'role' | 'children'> & { children?: ReactNode }

function ToggleControl({ variant, children, className = '', disabled, ...props }: ToggleControlProps & { variant: 'checkbox' | 'switch' }) {
  return <label className={`form-toggle form-toggle-${variant}${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}>
    <input {...props} type="checkbox" role={variant === 'switch' ? 'switch' : undefined} disabled={disabled} className="form-toggle-input" />
    {children != null ? <span className="form-toggle-label">{children}</span> : null}
  </label>
}

export function CheckboxControl(props: ToggleControlProps) {
  return <ToggleControl {...props} variant="checkbox" />
}

export function SwitchControl(props: ToggleControlProps) {
  return <ToggleControl {...props} variant="switch" />
}
