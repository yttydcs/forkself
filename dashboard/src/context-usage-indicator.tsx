import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRightLeft } from 'lucide-react'
import type { SessionContextUsage } from './types'
import { Button, useFloatingPosition } from './ui'

export type ContextUsageTone = 'neutral' | 'warning' | 'danger'

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    const formatted = millions >= 10 ? Math.round(millions).toString() : millions.toFixed(1).replace(/\.0$/, '')
    return `${formatted}M`
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000
    const formatted = thousands >= 10 ? Math.round(thousands).toString() : thousands.toFixed(1).replace(/\.0$/, '')
    return `${formatted}K`
  }
  return Math.round(tokens).toString()
}

export function contextUsageMetrics(usage: SessionContextUsage): {
  hasWindow: boolean
  ratio: number
  percent: number | null
  displayLabel: string
  tone: ContextUsageTone
} {
  const used = Math.max(0, usage.usedTokens)
  const windowSize = usage.contextWindow && usage.contextWindow > 0 ? usage.contextWindow : 0
  if (windowSize <= 0) {
    return {
      hasWindow: false,
      ratio: 0,
      percent: null,
      displayLabel: formatCompactTokens(used),
      tone: 'neutral',
    }
  }
  const rawPercent = (used / windowSize) * 100
  const clampedRatio = Math.min(1, Math.max(0, used / windowSize))
  const roundedPercent = Math.min(100, Math.round(rawPercent))
  const displayLabel = used > 0 && roundedPercent === 0 ? '<1%' : `${roundedPercent}%`
  const tone: ContextUsageTone = rawPercent >= 90 ? 'danger' : rawPercent >= 70 ? 'warning' : 'neutral'
  return {
    hasWindow: true,
    ratio: clampedRatio,
    percent: roundedPercent,
    displayLabel,
    tone,
  }
}

const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export function ContextUsageIndicator({
  usage,
  onHandoff,
  disabled = false,
}: {
  usage?: SessionContextUsage
  onHandoff?: () => void
  disabled?: boolean
}) {
  const popoverId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const open = hovered || pinned

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  useEffect(() => clearCloseTimer, [])

  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef,
    wrapperRef,
    align: 'end',
    preferredSide: 'above',
    onClose: (restoreFocus) => {
      clearCloseTimer()
      setHovered(false)
      setPinned(false)
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
    },
  })

  if (!usage || usage.usedTokens <= 0) return null

  const metrics = contextUsageMetrics(usage)
  const dashOffset = RING_CIRCUMFERENCE * (1 - Math.max(0.04, metrics.ratio))
  const hasBreakdown = Boolean(
    (usage.inputTokens && usage.inputTokens > 0) ||
    (usage.cachedTokens && usage.cachedTokens > 0) ||
    (usage.outputTokens && usage.outputTokens > 0),
  )

  function openHover() {
    clearCloseTimer()
    if (!open) prepareHost()
    setHovered(true)
  }

  function scheduleCloseHover() {
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      setHovered(false)
    }, 130)
  }

  function togglePinned() {
    clearCloseTimer()
    if (!open) prepareHost()
    setPinned((current) => !current)
    if (pinned) setHovered(false)
  }

  function closeAll() {
    clearCloseTimer()
    setHovered(false)
    setPinned(false)
  }

  return (
    <div
      ref={wrapperRef}
      className="context-usage-wrap"
      onMouseEnter={openHover}
      onMouseLeave={scheduleCloseHover}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`context-usage-trigger is-${metrics.tone}${open ? ' is-open' : ''}`}
        aria-label={`上下文占用 ${metrics.displayLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={togglePinned}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            closeAll()
          }
        }}
      >
        {metrics.hasWindow ? (
          <svg className="context-usage-ring" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeWidth="2.1"
            />
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 8 8)"
            />
          </svg>
        ) : (
          <svg className="context-usage-ring is-indeterminate" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.45"
              strokeWidth="1.75"
            />
            <circle
              cx="8"
              cy="8"
              r="1.75"
              fill="currentColor"
              fillOpacity="0.6"
            />
          </svg>
        )}
        <span className="context-usage-label">{metrics.displayLabel}</span>
      </button>
      {open && host ? createPortal(
        <div
          ref={popupRef}
          id={popoverId}
          role="dialog"
          aria-label="上下文占用详情"
          className="context-usage-popover"
          data-placement={position?.side}
          style={{
            position: 'fixed',
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            maxWidth: Math.min(position?.maxWidth ?? 264, 264),
            visibility: position ? 'visible' : 'hidden',
          }}
          onMouseEnter={openHover}
          onMouseLeave={scheduleCloseHover}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              closeAll()
              triggerRef.current?.focus({ preventScroll: true })
            }
          }}
        >
          <div className="context-usage-popover-head">
            <span className="context-usage-popover-title">上下文占用</span>
            <span className={`context-usage-badge is-${metrics.tone}`}>{metrics.displayLabel}</span>
          </div>
          {metrics.hasWindow ? (
            <div className="context-usage-bar" aria-hidden="true">
              <div
                className={`context-usage-bar-fill is-${metrics.tone}`}
                style={{ width: `${Math.min(100, Math.max(2, Math.round(metrics.ratio * 100)))}%` }}
              />
            </div>
          ) : null}
          <dl className="context-usage-stats">
            <div className="context-usage-stat-row is-primary">
              <dt>{metrics.hasWindow ? '已用 / 上限' : '已用 Token'}</dt>
              <dd className="mono">
                {metrics.hasWindow
                  ? `${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(usage.contextWindow!)}`
                  : formatCompactTokens(usage.usedTokens)}
              </dd>
            </div>
            {hasBreakdown ? (
              <>
                {usage.inputTokens && usage.inputTokens > 0 ? (
                  <div className="context-usage-stat-row">
                    <dt>输入</dt>
                    <dd className="mono">{formatCompactTokens(usage.inputTokens)}</dd>
                  </div>
                ) : null}
                {usage.cachedTokens && usage.cachedTokens > 0 ? (
                  <div className="context-usage-stat-row">
                    <dt>缓存</dt>
                    <dd className="mono">{formatCompactTokens(usage.cachedTokens)}</dd>
                  </div>
                ) : null}
                {usage.outputTokens && usage.outputTokens > 0 ? (
                  <div className="context-usage-stat-row">
                    <dt>输出</dt>
                    <dd className="mono">{formatCompactTokens(usage.outputTokens)}</dd>
                  </div>
                ) : null}
              </>
            ) : null}
          </dl>
          {metrics.tone !== 'neutral' ? (
            <p className={`context-usage-tip is-${metrics.tone}`}>
              {metrics.tone === 'danger' ? '上下文已接近上限，建议交接开启新会话。' : '上下文占用较高，可随时交接开新会话。'}
            </p>
          ) : null}
          {onHandoff ? (
            <div className="context-usage-popover-footer">
              <Button
                variant={metrics.tone === 'danger' ? 'primary' : 'quiet'}
                size="sm"
                className="context-usage-handoff-btn"
                disabled={disabled}
                onClick={() => {
                  closeAll()
                  onHandoff()
                }}
              >
                <ArrowRightLeft size={13} aria-hidden="true" />
                <span>交接开新会话</span>
              </Button>
            </div>
          ) : null}
        </div>,
        host,
      ) : null}
    </div>
  )
}
