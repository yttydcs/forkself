import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { ArrowUpRight, Eye, EyeOff, KeyRound, ShieldCheck, Ticket } from 'lucide-react'
import type { PlatformApi } from './api'
import type { AccountInput, AuthStatus, InvitationPreview, RegisterInput } from './types'
import { extractInviteTokenInput, roleLabels } from './composer-helpers'
import { BrandMark } from './brand-mark'
import { ConnectionDialog } from './dialogs'
import { CheckboxControl, FormField } from './form-controls'
import { EnsureToastProvider } from './toast'
import { errorMessage } from './use-platform'
import { Button, Notice, time } from './ui'

type AuthMode = 'login' | 'bootstrap' | 'register'

type Props = {
  authStatus: AuthStatus | null
  statusLoading: boolean
  statusError: string | null
  initialInviteToken: string | null
  onRetryStatus: () => void
  onLogin: (email: string, password: string, rememberMe: boolean) => Promise<void>
  onBootstrap: (input: AccountInput, ownerProof: string) => Promise<void>
  onRegister: (input: RegisterInput) => Promise<void>
  onPreviewInvite: (token: string) => Promise<InvitationPreview>
  onLegacyConnect: (api: PlatformApi) => Promise<void>
}

export function AuthEntryPage(props: Props) {
  return (
    <EnsureToastProvider>
      <AuthEntryPageInner {...props} />
    </EnsureToastProvider>
  )
}

function AuthEntryPageInner({
  authStatus,
  statusLoading,
  statusError,
  initialInviteToken,
  onRetryStatus,
  onLogin,
  onBootstrap,
  onRegister,
  onPreviewInvite,
  onLegacyConnect,
}: Props) {
  const showBootstrap = Boolean(authStatus?.setupRequired)
  const [mode, setMode] = useState<AuthMode>(() => {
    if (authStatus?.setupRequired) return 'bootstrap'
    if (initialInviteToken) return 'register'
    return 'login'
  })
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [rememberMe, setRememberMe] = useState(true)
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [ownerProof, setOwnerProof] = useState('')
  const [inviteInput, setInviteInput] = useState(initialInviteToken ?? '')
  const [preview, setPreview] = useState<InvitationPreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)

  const tabBaseId = useId()
  const ownerProofId = useId()
  const inviteId = useId()
  const nameId = useId()
  const emailId = useId()
  const passwordId = useId()
  const confirmPasswordId = useId()
  const durationHintId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const emailEditedInRegisterRef = useRef(false)
  const emailRef = useRef(email)
  emailRef.current = email

  const effectiveMode: AuthMode = showBootstrap ? 'bootstrap' : mode === 'bootstrap' ? 'login' : mode

  useEffect(() => {
    if (authStatus?.setupRequired) {
      setMode('bootstrap')
      setPreview(null)
      setPreviewError(null)
      setPreviewing(false)
      return
    }
    if (initialInviteToken) {
      setInviteInput(initialInviteToken)
      setMode('register')
      emailEditedInRegisterRef.current = false
    } else {
      setMode((current) => (current === 'bootstrap' ? 'login' : current))
    }
  }, [authStatus?.setupRequired, initialInviteToken])

  useEffect(() => {
    const token = extractInviteTokenInput(inviteInput)
    if (showBootstrap || effectiveMode !== 'register' || !token) {
      setPreview(null)
      setPreviewError(null)
      setPreviewing(false)
      return
    }
    let active = true
    setPreviewing(true)
    setPreviewError(null)
    const timer = window.setTimeout(() => {
      void onPreviewInvite(token)
        .then((result) => {
          if (!active) return
          setPreview(result)
          if (result.email && (!emailEditedInRegisterRef.current || !emailRef.current.trim())) {
            setEmail(result.email)
          }
        })
        .catch((caught) => {
          if (!active) return
          setPreview(null)
          setPreviewError(errorMessage(caught))
        })
        .finally(() => {
          if (active) setPreviewing(false)
        })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [showBootstrap, effectiveMode, inviteInput, onPreviewInvite])

  function switchMode(next: 'login' | 'register') {
    if (next === effectiveMode) return
    setMode(next)
    setError(null)
    setPreview(null)
    setPreviewError(null)
    setPreviewing(false)
    setConfirmPassword('')
    setShowPassword(false)
    setShowConfirmPassword(false)
    emailEditedInRegisterRef.current = false
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const tabs: Array<'login' | 'register'> = ['login', 'register']
    const nextIndex =
      event.key === 'ArrowRight'
        ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (index + tabs.length - 1) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : -1
    if (nextIndex < 0) return
    event.preventDefault()
    switchMode(tabs[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  const emailMismatch = effectiveMode === 'register' && Boolean(
    preview?.email && email.trim() && preview.email.toLowerCase() !== email.trim().toLowerCase(),
  )

  async function submitPrimary(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      if (effectiveMode === 'login') {
        await onLogin(email.trim(), password, rememberMe)
      } else {
        if (!name.trim()) {
          throw new Error('请输入显示名称。')
        }
        if (password.length < 15 || password.length > 128) {
          throw new Error('新密码长度需为 15 至 128 个字符。')
        }
        if (password !== confirmPassword) {
          throw new Error('两次输入的密码不一致。')
        }
        if (effectiveMode === 'bootstrap') {
          if (!ownerProof.trim()) {
            throw new Error('请输入现有管理令牌。')
          }
          await onBootstrap({ email: email.trim(), name: name.trim(), password, rememberMe }, ownerProof.trim())
        } else {
          const token = extractInviteTokenInput(inviteInput)
          if (!token) throw new Error('请输入有效的项目邀请链接或凭据。')
          if (emailMismatch) throw new Error(`该邀请限定使用邮箱 ${preview?.email}。`)
          await onRegister({ email: email.trim(), name: name.trim(), password, inviteToken: token, rememberMe })
        }
      }
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setPending(false)
    }
  }

  const registerBlocked =
    effectiveMode === 'register' && (previewing || Boolean(previewError) || !preview || emailMismatch)

  const formContent = (
    <form className="auth-form" onSubmit={(event) => void submitPrimary(event)}>
      {effectiveMode === 'bootstrap' ? (
        <>
          <div className="auth-context-note">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>创建首个管理员账户，并凭现有管理令牌接管平台已有资源。</span>
          </div>
          <FormField label="现有管理令牌" htmlFor={ownerProofId} required>
            <input
              id={ownerProofId}
              autoFocus
              type="password"
              name="ownerProof"
              autoComplete="off"
              value={ownerProof}
              onChange={(event) => setOwnerProof(event.target.value)}
              required
              placeholder="输入管理令牌"
            />
          </FormField>
          <FormField label="显示名称" htmlFor={nameId} required>
            <input
              id={nameId}
              type="text"
              name="name"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={120}
              placeholder="管理员姓名"
            />
          </FormField>
        </>
      ) : null}

      {effectiveMode === 'register' ? (
        <>
          <FormField label="邀请链接或凭据" htmlFor={inviteId} required>
            <input
              id={inviteId}
              autoFocus={!initialInviteToken}
              type="text"
              name="inviteToken"
              autoComplete="off"
              value={inviteInput}
              onChange={(event) => {
                setInviteInput(event.target.value)
                setPreview(null)
                setPreviewError(null)
                setError(null)
                emailEditedInRegisterRef.current = false
              }}
              required
              placeholder="粘贴邀请链接或邀请凭据"
            />
          </FormField>
          {previewing ? <p className="field-hint" role="status">正在校验邀请信息…</p> : null}
          {preview ? (
            <div className="invite-preview-box">
              <Ticket size={15} aria-hidden="true" />
              <div>
                <strong>将加入项目：{preview.project.name}</strong>
                <span>权限：{roleLabels[preview.role]} · {preview.permanent || !preview.expiresAt ? '永久有效' : `有效期至 ${time(preview.expiresAt)}`}{preview.email ? ` · 限定邮箱 ${preview.email}` : ''}</span>
              </div>
            </div>
          ) : null}
          {previewError ? <Notice tone="error">{previewError}</Notice> : null}
          <FormField label="显示名称" htmlFor={nameId} required>
            <input
              id={nameId}
              type="text"
              name="name"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={120}
              placeholder="你的名称"
            />
          </FormField>
        </>
      ) : null}

      <FormField label="邮箱" htmlFor={emailId} required={effectiveMode !== 'login'}>
        <input
          id={emailId}
          autoFocus={effectiveMode === 'login'}
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          onChange={(event) => {
            if (effectiveMode === 'register') emailEditedInRegisterRef.current = true
            setEmail(event.target.value)
          }}
          required
          placeholder="name@example.com"
        />
      </FormField>
      {emailMismatch ? (
        <Notice tone="warning">该邀请限定使用邮箱 {preview?.email}，与当前输入的邮箱不一致。</Notice>
      ) : null}

      <FormField label="密码" htmlFor={passwordId} required={effectiveMode !== 'login'}>
        <div className="auth-password-field">
          <input
            id={passwordId}
            type={showPassword ? 'text' : 'password'}
            name="password"
            autoComplete={effectiveMode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={effectiveMode === 'login' ? undefined : 15}
            maxLength={effectiveMode === 'login' ? undefined : 128}
            placeholder={effectiveMode === 'login' ? '输入登录密码' : '15 至 128 位字符'}
          />
          <button
            type="button"
            className="auth-password-toggle"
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            aria-pressed={showPassword}
            onClick={() => setShowPassword((current) => !current)}
          >
            {showPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
          </button>
        </div>
      </FormField>

      {effectiveMode !== 'login' ? (
        <FormField label="确认密码" htmlFor={confirmPasswordId} required>
          <div className="auth-password-field">
            <input
              id={confirmPasswordId}
              type={showConfirmPassword ? 'text' : 'password'}
              name="confirmPassword"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
              minLength={15}
              maxLength={128}
              placeholder="再次输入密码"
            />
            <button
              type="button"
              className="auth-password-toggle"
              aria-label={showConfirmPassword ? '隐藏确认密码' : '显示确认密码'}
              aria-pressed={showConfirmPassword}
              onClick={() => setShowConfirmPassword((current) => !current)}
            >
              {showConfirmPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
            </button>
          </div>
        </FormField>
      ) : null}

      <div className="auth-remember">
        <CheckboxControl
          name="rememberMe"
          checked={rememberMe}
          disabled={pending}
          aria-describedby={durationHintId}
          onChange={(event) => setRememberMe(event.target.checked)}
        >
          保持登录
        </CheckboxControl>
        <span id={durationHintId}>{rememberMe ? '30 天未使用将自动退出' : '12 小时后退出'}</span>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}

      <div className="auth-actions">
        <Button type="submit" variant="primary" disabled={pending || statusLoading || registerBlocked}>
          {pending
            ? '正在提交…'
            : effectiveMode === 'bootstrap'
              ? '完成初始化并进入'
              : effectiveMode === 'register'
                ? '创建账户并接受邀请'
                : '登录工作台'}
          <ArrowUpRight size={15} />
        </Button>
      </div>
    </form>
  )

  return (
    <main className="auth-shell" aria-label="账户入口">
      <section className="auth-panel">
        <header className="auth-header">
          <div className="auth-brand">
            <BrandMark size={36} />
            <div>
              <h1>ForkSelf · 分身</h1>
              <p>跨机器协作的编程工作台</p>
            </div>
          </div>
        </header>

        {statusError ? (
          <Notice>
            {statusError}
            <button type="button" onClick={onRetryStatus}>重新检查服务</button>
          </Notice>
        ) : null}

        {!showBootstrap ? (
          <div className="auth-tabs" role="tablist" aria-label="认证方式">
            {(
              [
                { id: 'login', label: '登录' },
                { id: 'register', label: '受邀注册' },
              ] as const
            ).map((tab, index) => (
              <button
                key={tab.id}
                ref={(el) => { tabRefs.current[index] = el }}
                id={`${tabBaseId}-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={effectiveMode === tab.id}
                aria-controls={`${tabBaseId}-panel`}
                tabIndex={effectiveMode === tab.id ? 0 : -1}
                className={effectiveMode === tab.id ? 'is-active' : ''}
                onClick={() => switchMode(tab.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        ) : null}

        {showBootstrap ? (
          formContent
        ) : (
          <div
            role="tabpanel"
            id={`${tabBaseId}-panel`}
            aria-labelledby={`${tabBaseId}-${effectiveMode}`}
          >
            {formContent}
          </div>
        )}

        <div className="auth-advanced">
          <Button variant="quiet" size="sm" onClick={() => setConnectOpen(true)}>
            <KeyRound size={13} aria-hidden="true" />
            高级连接设置
          </Button>
        </div>
      </section>

      {connectOpen ? (
        <ConnectionDialog
          current={null}
          close={() => setConnectOpen(false)}
          onConnect={async (candidate) => {
            await onLegacyConnect(candidate)
            setConnectOpen(false)
          }}
          hideAdminTokenPlaceholder
        />
      ) : null}
    </main>
  )
}
