import { useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, KeyRound, Lock, Plus, RefreshCw, X } from 'lucide-react'
import type { PlatformApi } from './api'
import { toSaveVariableInput } from './configuration-variables-contract'
import { FormField } from './form-controls'
import { tokenScopes } from './memory-contract'
import type { AccountTokenLimits, CreatedMemoryToken, MemoryTokenMode, PersonalAccessToken, TokenScope } from './memory-contract'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type { Project } from './types'
import { ConfirmDialog, Modal, Notice, Tooltip, time } from './ui'
import { Badge, Checkbox, Input, Skeleton, UIButton } from '@/components/ui'
import { errorMessage } from './use-platform'
import './account-tokens-panel.css'

type Props = {
  api: PlatformApi
  active: boolean
  projects?: readonly Project[]
}

type TokenDraft = {
  name: string
  mode: MemoryTokenMode
  allowDelete: boolean
  scopes: TokenScope[]
  allScopes: boolean
  includeGlobal: boolean
  projectIds: string[]
}

const emptyDraft: TokenDraft = {
  name: '',
  mode: 'write',
  allowDelete: false,
  scopes: ['memory'],
  allScopes: true,
  includeGlobal: true,
  projectIds: [],
}

const modeLabels: Record<MemoryTokenMode, string> = {
  write: '读写',
  read: '只读',
}

const modeOptions: ChoiceOption<MemoryTokenMode>[] = [
  { value: 'write', label: '读写' },
  { value: 'read', label: '只读' },
]

export const tokenScopeLabels: Record<TokenScope, string> = {
  memory: '记忆',
  files: '文件',
  tables: '数据表格',
  messages: '消息',
  scripts: '脚本',
}

function formatProjectScopes(token: PersonalAccessToken, projects: readonly Project[]): string {
  if (token.allScopes) return '全部范围'
  const parts: string[] = []
  if (token.includeGlobal) parts.push('全局与个人')
  for (const projectId of token.projectIds) {
    const matched = projects.find((project) => project.id === projectId)
    parts.push(matched ? matched.name : '不可访问的项目')
  }
  return parts.length ? parts.join('、') : '未指定范围'
}

export function AccountTokensPanel(props: Props) {
  return (
    <EnsureToastProvider>
      <AccountTokensPanelInner {...props} />
    </EnsureToastProvider>
  )
}

function AccountTokensPanelInner({ api, active, projects = [] }: Props) {
  const toast = useToast()
  const [hasActivated, setHasActivated] = useState(active)
  const [tokens, setTokens] = useState<PersonalAccessToken[]>([])
  const [limits, setLimits] = useState<AccountTokenLimits | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)

  const [createOpen, setCreateOpen] = useState(false)
  const [draft, setDraft] = useState<TokenDraft>(emptyDraft)
  const [createError, setCreateError] = useState<string | null>(null)

  const [createdBanner, setCreatedBanner] = useState<CreatedMemoryToken | null>(null)
  const [secretCopied, setSecretCopied] = useState(false)
  const [secretSavedToVar, setSecretSavedToVar] = useState(false)
  const [bannerError, setBannerError] = useState<string | null>(null)
  const [confirmDismissBanner, setConfirmDismissBanner] = useState(false)

  const [revokeTarget, setRevokeTarget] = useState<PersonalAccessToken | null>(null)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  const formId = useId()
  const alive = useRef(true)
  const identity = api.identityKey

  useEffect(() => {
    if (active) setHasActivated(true)
  }, [active])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (!hasActivated || api.hasLegacyCredential) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.accountTokens(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setTokens(result.tokens)
        setLimits(result.limits)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, hasActivated, revision])

  const activeTokenCount = tokens.filter((token) => !token.revokedAt).length
  const tokenLimitReached = Boolean(limits && activeTokenCount >= limits.maxTokensPerUser)
  const orderedTokens = [...tokens].sort((a, b) => Number(Boolean(a.revokedAt)) - Number(Boolean(b.revokedAt)))

  async function copySecret(secret: string) {
    try {
      await navigator.clipboard.writeText(secret)
      if (!alive.current) return
      setSecretCopied(true)
      setBannerError(null)
      toast.success('已复制明文令牌。')
    } catch {
      if (alive.current) toast.error('剪贴板不可用，请手动选择文本复制。')
    }
  }

  async function saveSecretToVariable() {
    if (!createdBanner || busy) return
    setBusy(true)
    setBannerError(null)
    try {
      const current = await api.configurationVariables()
      if (!alive.current || api.identityKey !== identity) return
      const existing = current.variables.find((entry) => entry.name === 'memory_token')
      const nextEntry = {
        name: 'memory_token',
        secret: true,
        value: createdBanner.secret,
        ...(existing?.secret && existing.overrideMachines?.length ? { keepOverrideMachines: [...existing.overrideMachines] } : {}),
      }
      const nextVariables = existing
        ? current.variables.map((entry) => (entry.name === 'memory_token' ? nextEntry : toSaveVariableInput(entry)))
        : [...current.variables.map(toSaveVariableInput), nextEntry]
      await api.saveConfigurationVariables({ expectedVersion: current.version, variables: nextVariables })
      if (!alive.current || api.identityKey !== identity) return
      setSecretSavedToVar(true)
      toast.success('已加密保存到配置变量 secret.memory_token。')
    } catch (caught) {
      if (alive.current && api.identityKey === identity) setBannerError(errorMessage(caught))
    } finally {
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  async function createToken() {
    if (busy) return
    setCreateError(null)
    const name = draft.name.trim()
    if (!name) { setCreateError('请填写令牌名称。'); return }
    if (!draft.scopes.length) { setCreateError('请至少选择一个权限模块。'); return }
    if (!draft.allScopes && !draft.includeGlobal && !draft.projectIds.length) {
      setCreateError('请至少选择一个项目或勾选全局范围。')
      return
    }
    setBusy(true)
    try {
      const result = await api.createAccountToken({
        name,
        mode: draft.mode,
        scopes: [...draft.scopes],
        allowDelete: draft.mode === 'write' ? draft.allowDelete : false,
        allScopes: draft.allScopes,
        includeGlobal: draft.allScopes || draft.includeGlobal,
        projectIds: draft.allScopes ? [] : [...draft.projectIds],
      })
      if (!alive.current || api.identityKey !== identity) return
      setCreatedBanner(result)
      setSecretCopied(false)
      setSecretSavedToVar(false)
      setBannerError(null)
      setCreateOpen(false)
      setCreateError(null)
      setDraft(emptyDraft)
      setTokens((current) => [result.token, ...current.filter((item) => item.id !== result.token.id)])
      setRevision((current) => current + 1)
      toast.success('个人访问令牌已创建。')
    } catch (caught) {
      if (alive.current && api.identityKey === identity) setCreateError(errorMessage(caught))
    } finally {
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  async function executeRevoke(target: PersonalAccessToken) {
    if (busy) return
    setBusy(true)
    setRevokeError(null)
    try {
      const result = await api.revokeAccountToken(target.id)
      if (!alive.current || api.identityKey !== identity) return
      setTokens((current) => current.map((item) => (item.id === result.token.id ? result.token : item)))
      setRevokeTarget(null)
      setRevokeError(null)
      if (createdBanner?.token.id === target.id) {
        setCreatedBanner(null)
        setConfirmDismissBanner(false)
      }
      setRevision((current) => current + 1)
      toast.success(`已吊销「${target.name}」。`)
    } catch (caught) {
      if (alive.current && api.identityKey === identity) setRevokeError(errorMessage(caught))
    } finally {
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  function dismissBannerImmediate() {
    setConfirmDismissBanner(false)
    setCreatedBanner(null)
    setSecretCopied(false)
    setSecretSavedToVar(false)
    setBannerError(null)
  }

  function requestDismissBanner() {
    if (busy) return
    if (createdBanner && !secretCopied && !secretSavedToVar) {
      setConfirmDismissBanner(true)
      return
    }
    dismissBannerImmediate()
  }

  function toggleScope(scope: TokenScope, checked: boolean) {
    setDraft((current) => {
      const next = checked
        ? [...current.scopes.filter((item) => item !== scope), scope]
        : current.scopes.filter((item) => item !== scope)
      return { ...current, scopes: next }
    })
    setCreateError(null)
  }

  return (
    <section className="account-tokens-section" aria-label="访问令牌">
      <header className="account-tokens-header">
        <div className="account-tokens-heading">
          <KeyRound size={15} strokeWidth={1.75} aria-hidden="true" />
          <h2>访问令牌</h2>
        </div>
        <div className="account-tokens-actions">
          <Tooltip content="刷新令牌">
            <UIButton
              variant="ghost"
              size="icon-sm"
              aria-label="刷新令牌"
              disabled={busy || loading}
              onClick={() => setRevision((current) => current + 1)}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
            </UIButton>
          </Tooltip>
          <UIButton
            size="sm"
            variant="default"
            disabled={busy || loading || tokenLimitReached}
            title={tokenLimitReached ? `已达到令牌上限（${activeTokenCount}/${limits?.maxTokensPerUser}）` : undefined}
            onClick={() => {
              setDraft(emptyDraft)
              setCreateError(null)
              setCreateOpen(true)
            }}
          >
            <Plus size={14} />新建令牌
          </UIButton>
        </div>
      </header>

      {error ? <Notice tone="error">{error}</Notice> : null}

      {tokenLimitReached ? (
        <p className="account-tokens-limit">
          已达到有效访问令牌上限（{activeTokenCount}/{limits?.maxTokensPerUser}），吊销不用的令牌后可继续新建。
        </p>
      ) : null}

      {createdBanner ? (
        <div className="account-token-secret-banner" role="region" aria-label="新创建的访问令牌">
          <div className="account-token-secret-head">
            <span className="success-line">
              <Check size={15} aria-hidden="true" />
              令牌「{createdBanner.token.name}」已创建
            </span>
            <Tooltip content="关闭提示">
              <UIButton
                variant="ghost"
                size="icon-sm"
                aria-label="关闭明文提示"
                disabled={busy}
                onClick={requestDismissBanner}
              >
                <X size={14} />
              </UIButton>
            </Tooltip>
          </div>
          <Notice tone="warning">明文密钥只显示这一次，关闭或刷新后无法再查看，请立即复制保存。</Notice>
          {bannerError ? <Notice tone="error">{bannerError}</Notice> : null}
          <div className="token-field">
            <Input
              readOnly
              className="font-mono text-xs"
              value={createdBanner.secret}
              aria-label="明文访问令牌"
              autoComplete="off"
              onFocus={(event) => event.currentTarget.select()}
            />
            <UIButton variant="outline" size="sm" disabled={busy} onClick={() => void copySecret(createdBanner.secret)}>
              {secretCopied ? <Check size={14} /> : <Copy size={14} />}
              {secretCopied ? '已复制' : '复制明文'}
            </UIButton>
          </div>
          <div className="account-token-secret-footer">
            <span className="account-token-secret-meta">
              前缀：{createdBanner.token.prefix} · 权限：{modeLabels[createdBanner.token.mode]}
            </span>
            <div className="account-token-secret-actions">
              {createdBanner.token.scopes.includes('memory') ? (
                <UIButton variant="ghost" size="sm" disabled={busy || secretSavedToVar} onClick={() => void saveSecretToVariable()}>
                  {secretSavedToVar ? <Check size={13} /> : <Lock size={13} />}
                  {secretSavedToVar ? '已保存到 secret.memory_token' : '保存到 secret.memory_token'}
                </UIButton>
              ) : null}
              <UIButton variant="ghost" size="sm" disabled={busy} onClick={requestDismissBanner}>
                {secretCopied || secretSavedToVar ? '我已保存，收起' : '关闭提示'}
              </UIButton>
            </div>
          </div>
        </div>
      ) : null}

      {loading && !tokens.length ? (
        <div className="flex flex-col gap-2" role="status" aria-label="正在加载令牌">
          <Skeleton className="h-16 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      ) : null}
      {!loading && !tokens.length ? <p className="account-tokens-empty">还没有创建访问令牌。</p> : null}

      {tokens.length > 0 ? (
        <div className="account-tokens-list">
          {orderedTokens.map((token) => (
            <article className={`account-token-card${token.revokedAt ? ' is-revoked' : ''}`} key={token.id}>
              <div className="account-token-main">
                <strong>{token.name}</strong>
                <code>{token.prefix}…</code>
                <span className="account-token-badges">
                  <Badge variant="secondary">{modeLabels[token.mode]}</Badge>
                  {token.allowDelete ? <Badge variant="outline">允许永久删除</Badge> : null}
                  {token.revokedAt ? (
                    <Badge variant="secondary" className="line-through opacity-75">已吊销</Badge>
                  ) : (
                    <Badge variant="success">可用</Badge>
                  )}
                </span>
              </div>
              <div className="account-token-meta">
                <span className="account-token-scopes" aria-label="权限模块">
                  {token.scopes.map((scope) => (
                    <span className="account-token-scope-chip" key={scope}>
                      {tokenScopeLabels[scope]}
                    </span>
                  ))}
                </span>
                <span>{formatProjectScopes(token, projects)}</span>
                <span>{token.lastUsedAt ? `最后使用 ${time(token.lastUsedAt)}` : '尚未使用'}</span>
                <span>创建于 {time(token.createdAt)}</span>
              </div>
              {!token.revokedAt ? (
                <UIButton
                  variant="ghost"
                  size="sm"
                  className="account-token-revoke text-muted-foreground hover:text-destructive"
                  disabled={busy}
                  onClick={() => { setRevokeError(null); setRevokeTarget(token) }}
                >
                  吊销
                </UIButton>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {createOpen ? (
        <Modal
          title="新建令牌"
          wide
          preventClose={busy}
          close={() => { if (!busy) { setCreateOpen(false); setCreateError(null) } }}
        >
          <form
            className="dialog-body account-token-form"
            onSubmit={(event) => {
              event.preventDefault()
              void createToken()
            }}
          >
            {createError ? <Notice tone="error">{createError}</Notice> : null}
            <FormField label="名称" htmlFor={`${formId}-name`} required>
              <Input
                id={`${formId}-name`}
                aria-label="名称"
                autoFocus
                placeholder="例如：Codex Desktop"
                value={draft.name}
                onChange={(event) => { setDraft((current) => ({ ...current, name: event.target.value })); setCreateError(null) }}
                disabled={busy}
              />
            </FormField>

            <div className="account-token-form-row">
              <FormField label="访问模式">
                <SelectControl
                  label="访问模式"
                  value={draft.mode}
                  options={modeOptions}
                  onChange={(value) => {
                    setDraft((current) => ({
                      ...current,
                      mode: value,
                      allowDelete: value === 'write' ? current.allowDelete : false,
                    }))
                    setCreateError(null)
                  }}
                  disabled={busy}
                />
              </FormField>
              {draft.mode === 'write' ? (
                <label className="account-token-check">
                  <Checkbox
                    checked={draft.allowDelete}
                    onCheckedChange={(checked) => setDraft((current) => ({ ...current, allowDelete: checked === true }))}
                    disabled={busy}
                  />
                  <span>允许永久删除</span>
                </label>
              ) : null}
            </div>

            <fieldset className="account-token-fieldset">
              <legend>权限模块</legend>
              <div className="account-token-scope-grid">
                {tokenScopes.map((scope) => (
                  <label className="account-token-check" key={scope}>
                    <Checkbox
                      checked={draft.scopes.includes(scope)}
                      onCheckedChange={(checked) => toggleScope(scope, checked === true)}
                      disabled={busy}
                    />
                    <span>{tokenScopeLabels[scope]}</span>
                  </label>
                ))}
              </div>
              {draft.scopes.length === 0 ? (
                <span className="form-field-error" role="alert">请至少选择一个权限模块。</span>
              ) : null}
            </fieldset>

            <fieldset className="account-token-fieldset">
              <legend>项目范围</legend>
              <label className="account-token-check">
                <Checkbox
                  checked={draft.allScopes}
                  onCheckedChange={(checked) => {
                    const next = checked === true
                    setDraft((current) => ({
                      ...current,
                      allScopes: next,
                      ...(next ? { includeGlobal: true } : {}),
                    }))
                    setCreateError(null)
                  }}
                  disabled={busy}
                />
                <span>允许访问全部可见范围（含全局与所有项目）</span>
              </label>
              {!draft.allScopes ? (
                <div className="account-token-project-list">
                  <label className="account-token-check">
                    <Checkbox
                      checked={draft.includeGlobal}
                      onCheckedChange={(checked) => {
                        setDraft((current) => ({ ...current, includeGlobal: checked === true }))
                        setCreateError(null)
                      }}
                      disabled={busy}
                    />
                    <span>包含全局与个人资源</span>
                  </label>
                  {projects.map((project) => (
                    <label className="account-token-check" key={project.id}>
                      <Checkbox
                        checked={draft.projectIds.includes(project.id)}
                        onCheckedChange={(checked) => {
                          const next = checked === true
                          setDraft((current) => ({
                            ...current,
                            projectIds: next
                              ? [...current.projectIds, project.id]
                              : current.projectIds.filter((id) => id !== project.id),
                          }))
                          setCreateError(null)
                        }}
                        disabled={busy}
                      />
                      <span>{project.name}</span>
                    </label>
                  ))}
                </div>
              ) : null}
            </fieldset>

            <div className="dialog-actions">
              <UIButton variant="ghost" disabled={busy} onClick={() => { setCreateOpen(false); setCreateError(null) }}>
                取消
              </UIButton>
              <UIButton type="submit" variant="default" disabled={busy || !draft.name.trim() || draft.scopes.length === 0}>
                {busy ? '创建中…' : '创建令牌'}
              </UIButton>
            </div>
          </form>
        </Modal>
      ) : null}

      <ConfirmDialog
        open={confirmDismissBanner}
        title="确认关闭明文令牌提示？"
        description="关闭后将无法再次查看该明文令牌。"
        cancelLabel="返回复制"
        confirmLabel="确认关闭"
        variant="danger"
        onCancel={() => setConfirmDismissBanner(false)}
        onConfirm={dismissBannerImmediate}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="吊销访问令牌？"
        description={
          revokeTarget
            ? <>吊销后，使用「{revokeTarget.name}」的外部工具将立即失效，此操作无法恢复。</>
            : undefined
        }
        confirmLabel="确认吊销"
        busyLabel="吊销中…"
        variant="danger"
        busy={busy}
        error={revokeError}
        onCancel={() => { if (!busy) { setRevokeTarget(null); setRevokeError(null) } }}
        onConfirm={() => { if (revokeTarget) void executeRevoke(revokeTarget) }}
      />
    </section>
  )
}
