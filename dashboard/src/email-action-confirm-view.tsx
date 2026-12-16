import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Clock, LogIn, Mail, RefreshCw, ShieldCheck } from 'lucide-react'
import type { PlatformApi } from './api'
import { BrandMark } from './brand-mark'
import type { EmailActionConfirmResult, EmailActionPreview } from './message-contract'
import { interactionStatusLabels, interactionViaLabels } from './message-contract'
import type { User } from './types'
import { Button, Notice, time } from './ui'
import { errorMessage } from './use-platform'
import './messages.css'

type Props = {
  api: PlatformApi
  token: string
  currentUser?: User
  authChecking?: boolean
  onRequireLogin?: () => void
  onEnterWorkspace: () => void
}

export function EmailActionConfirmView({
  api,
  token,
  currentUser,
  authChecking = false,
  onRequireLogin,
  onEnterWorkspace,
}: Props) {
  const [preview, setPreview] = useState<EmailActionPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<EmailActionConfirmResult | null>(null)
  const requestSeqRef = useRef(0)

  const currentUserId = currentUser?.id ?? ''

  const loadPreview = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++requestSeqRef.current
      setLoading(true)
      setError(null)
      try {
        // Strictly read-only GET preview (immune to email security scanner prefetch)
        const res = await api.previewEmailAction(token, signal)
        if (!signal?.aborted && seq === requestSeqRef.current) setPreview(res)
      } catch (caught) {
        if (!signal?.aborted && seq === requestSeqRef.current) setError(errorMessage(caught))
      } finally {
        if (!signal?.aborted && seq === requestSeqRef.current) setLoading(false)
      }
    },
    [api, token],
  )

  // Clear stale preview/result/error and re-run read-only GET preview whenever token or signed-in user changes (never auto-POST!)
  useEffect(() => {
    setPreview(null)
    setResult(null)
    setError(null)
    setConfirming(false)
    const controller = new AbortController()
    void loadPreview(controller.signal)
    return () => controller.abort()
  }, [loadPreview, currentUserId])

  async function handleConfirm() {
    if (confirming || !preview?.canConfirm) return
    const seq = requestSeqRef.current
    setConfirming(true)
    setError(null)
    try {
      const res = await api.confirmEmailAction(token)
      if (seq !== requestSeqRef.current) return
      setResult(res)
      setPreview((cur) => (cur ? { ...cur, interaction: res.interaction, canConfirm: false } : cur))
    } catch (caught) {
      if (seq !== requestSeqRef.current) return
      setError(errorMessage(caught))
    } finally {
      if (seq === requestSeqRef.current) setConfirming(false)
    }
  }

  const interaction = result?.interaction ?? preview?.interaction ?? null
  const isSettled = Boolean(interaction && interaction.status !== 'open')
  const needsLogin = !authChecking && !currentUser && Boolean(onRequireLogin)

  return (
    <main className="email-action-shell" aria-label="邮件操作安全确认">
      <section className="email-action-card">
        <div className="email-action-brand">
          <BrandMark size={20} />
          <span>AI Builder · 邮件审批安全确认</span>
        </div>

        {loading && !preview ? (
          <p className="muted-note" role="status">正在加载待确认内容（只读预览）…</p>
        ) : null}

        {error ? (
          <Notice tone="error">
            <span>{error}</span>
            <Button variant="quiet" size="sm" onClick={() => void loadPreview()}>
              <RefreshCw size={13} />重试
            </Button>
          </Notice>
        ) : null}

        {preview && interaction ? (
          <>
            <div className="messages-card-head">
              <h1>{interaction.title}</h1>
              <span className={`msg-status-badge msg-status-${interaction.status === 'resolved' ? 'succeeded' : interaction.status === 'open' ? 'pending' : 'skipped'}`}>
                {interactionStatusLabels[interaction.status]}
              </span>
            </div>

            {interaction.summary ? <p className="email-action-summary">{interaction.summary}</p> : null}

            <div className="email-action-target">
              <span>
                <Mail size={14} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
                即将执行的操作：<strong>{preview.optionName}</strong>
              </span>
              {preview.expiresAt ? (
                <span className="muted-note">
                  <Clock size={12} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 3 }} />
                  截止 {time(preview.expiresAt)}
                </span>
              ) : null}
            </div>

            {result ? (
              result.outcome === 'won' ? (
                <Notice tone="info">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>确认已提交，操作「{preview.optionName}」已生效。</span>
                </Notice>
              ) : (
                <Notice tone="warning">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>
                    {result.detail ||
                      (result.outcome === 'lost_race'
                        ? `该审批已被 ${interaction.resolution?.actorName || '他人'} 通过 ${interactionViaLabels[interaction.resolution?.via ?? ''] ?? interaction.resolution?.via ?? '其他端'} 处理。`
                        : '该审批链接已过期或无法执行。')}
                  </span>
                </Notice>
              )
            ) : isSettled && interaction.resolution ? (
              <Notice tone="info">
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>
                  该请求已由 {interaction.resolution.actorName || '他人'} 通过{' '}
                  {interactionViaLabels[interaction.resolution.via] ?? interaction.resolution.via} 处理完成，无需重复确认。
                </span>
              </Notice>
            ) : needsLogin ? (
              <Notice tone="info">
                <LogIn size={15} aria-hidden="true" />
                <span>请先登录你的 AI Builder 账户，登录完成后将自动回到本页由你手动确认执行。</span>
              </Notice>
            ) : !preview.canConfirm ? (
              <Notice tone="warning">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>当前链接无法直接确认（可能已过期或当前账户无权限执行）。</span>
              </Notice>
            ) : null}

            <div className="email-action-footer">
              <Button variant="quiet" onClick={onEnterWorkspace}>
                进入工作台
              </Button>
              {!result && !isSettled && needsLogin ? (
                <Button variant="primary" onClick={onRequireLogin}>
                  <LogIn size={14} />登录并继续确认
                </Button>
              ) : !result && !isSettled && preview.canConfirm ? (
                <Button variant="primary" disabled={confirming || authChecking} onClick={() => void handleConfirm()}>
                  <ShieldCheck size={14} />
                  {confirming ? '正在确认…' : `确认执行「${preview.optionName}」`}
                </Button>
              ) : null}
            </div>
          </>
        ) : !loading ? (
          <div className="email-action-footer">
            {needsLogin ? (
              <Button variant="primary" onClick={onRequireLogin}>
                <LogIn size={14} />登录并继续确认
              </Button>
            ) : null}
            <Button variant="quiet" onClick={onEnterWorkspace}>
              返回工作台
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  )
}
