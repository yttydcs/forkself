import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Check, Copy, Globe, Link2, Trash2, Users } from 'lucide-react'
import type { PlatformApi } from './api'
import type { ProjectDetail, Session, SessionEvent, SessionShare, SessionShareContentMode, SessionShareInput, SessionSharePermission, SessionShareScope } from './types'
import { roleLabels } from './composer-helpers'
import { parseEventAttachments } from './conversation-attachments'
import { FormField } from './form-controls'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'
import { Button, Modal, Notice, time } from './ui'
import { UserAvatar } from './user-avatar'
import './session-sharing.css'

export function buildPublicShareUrl(origin: string, shareToken: string): string {
  return `${origin.replace(/\/$/, '')}/?share=${encodeURIComponent(shareToken)}`
}

const expiryOptions: ChoiceOption<string>[] = [
  { value: 'permanent', label: '永久有效' },
  { value: '3600', label: '1 小时' },
  { value: '86400', label: '24 小时' },
  { value: '604800', label: '7 天' },
  { value: '2592000', label: '30 天' },
]

const maxViewsOptions: ChoiceOption<string>[] = [
  { value: 'unlimited', label: '无限次数' },
  { value: '1', label: '1 次（阅后即焚）' },
  { value: '10', label: '10 次' },
  { value: '50', label: '50 次' },
  { value: 'custom', label: '自定义次数' },
]

const contentModeOptions: ChoiceOption<SessionShareContentMode>[] = [
  { value: 'live', label: '实时最新（持续同步后续对话）' },
  { value: 'snapshot', label: '静态快照（截止到指定对话位置）' },
]

const livePermissionOptions: ChoiceOption<SessionSharePermission>[] = [
  { value: 'read', label: '仅可查看 (read)', description: '可阅读会话记录，不能发送新消息' },
  { value: 'write', label: '可协同发言 (write)', description: '允许在当前会话发送新消息参与协作' },
]

const snapshotPermissionOptions: ChoiceOption<SessionSharePermission>[] = [
  { value: 'read', label: '仅可查看（静态快照不支持发送新消息）' },
]

function summarizeTurnText(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  if (!single) return '（空消息）'
  const chars = Array.from(single)
  return chars.length <= 36 ? single : `${chars.slice(0, 35).join('')}…`
}

function buildSnapshotCutoffOptions(events: readonly SessionEvent[]): { latestSeq: number; options: ChoiceOption<string>[] } {
  const latestSeq = events.reduce((max, ev) => Math.max(max, ev.sequence), 0)
  const options: ChoiceOption<string>[] = [
    { value: 'latest', label: `当前最新位置（序号 #${latestSeq}）` },
  ]
  // Collect visible user/assistant turns for precise snapshot cutoffs.
  const turns: Array<{ seq: number; role: '用户' | '助手'; text: string }> = []
  let assistantSeq = 0
  let assistantText = ''
  const flushAssistant = () => {
    if (assistantSeq > 0) {
      turns.push({ seq: assistantSeq, role: '助手', text: assistantText })
      assistantSeq = 0
      assistantText = ''
    }
  }
  for (const ev of events) {
    if (ev.type === 'user_message') {
      flushAssistant()
      turns.push({ seq: ev.sequence, role: '用户', text: ev.text ?? '' })
    } else if (ev.type === 'file_delivery') {
      const files = parseEventAttachments(ev.data?.attachments)
      if (!files.length) continue
      flushAssistant()
      turns.push({ seq: ev.sequence, role: '助手', text: files.map((file) => file.name || '附件').join('、') })
    } else if (ev.type === 'assistant_delta') {
      assistantSeq = ev.sequence
      assistantText += ev.text ?? ''
    } else if (ev.type === 'assistant_message') {
      if (assistantSeq > 0 && (ev.text ?? '') === assistantText) {
        assistantSeq = ev.sequence
      } else {
        flushAssistant()
        turns.push({ seq: ev.sequence, role: '助手', text: ev.text ?? '' })
      }
    }
  }
  flushAssistant()

  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]
    if (turn.seq <= 0 || turn.seq === latestSeq) continue
    options.push({
      value: String(turn.seq),
      label: `#${turn.seq} · ${turn.role}：${summarizeTurnText(turn.text)}`,
    })
  }
  return { latestSeq, options }
}

function isShareExpired(share: SessionShare): boolean {
  if (share.permanent || !share.expiresAt) return false
  const exp = Date.parse(share.expiresAt)
  return Number.isFinite(exp) && exp <= Date.now()
}

function isShareExhausted(share: SessionShare): boolean {
  return !share.unlimitedViews && Boolean(share.maxViews) && share.viewCount >= share.maxViews!
}

function isShareActive(share: SessionShare): boolean {
  if (share.revokedAt) return false
  if (isShareExpired(share)) return false
  if (isShareExhausted(share)) return false
  return true
}

export type SessionShareModalProps = {
  api: PlatformApi
  session: Session
  events: readonly SessionEvent[]
  projectDetail?: ProjectDetail
  origin: string
  close: () => void
  onSharesChanged?: (hasActiveShares: boolean) => void
}

export function SessionShareModal(props: SessionShareModalProps) {
  return (
    <EnsureToastProvider>
      <SessionShareModalInner {...props} />
    </EnsureToastProvider>
  )
}

function SessionShareModalInner({
  api,
  session,
  events,
  projectDetail,
  origin,
  close,
  onSharesChanged,
}: SessionShareModalProps) {
  const toast = useToast()
  const hasProject = Boolean(session.projectId)
  const [shares, setShares] = useState<SessionShare[]>([])
  const [sharesLoaded, setSharesLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadedProject, setLoadedProject] = useState<ProjectDetail | undefined>(projectDetail)

  const [scope, setScope] = useState<SessionShareScope>(hasProject ? 'project' : 'public')
  const [audience, setAudience] = useState<'all' | 'members'>('all')
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(() => new Set())
  const [contentMode, setContentMode] = useState<SessionShareContentMode>('live')
  const [cutoffValue, setCutoffValue] = useState('latest')
  const [permission, setPermission] = useState<SessionSharePermission>('read')
  const [expiry, setExpiry] = useState('604800')
  const [viewsMode, setViewsMode] = useState('unlimited')
  const [customViews, setCustomViews] = useState('20')

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [justCreated, setJustCreated] = useState<SessionShare | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const customViewsId = useId()
  const createdUrlId = useId()
  const aliveRef = useRef(true)
  const onSharesChangedRef = useRef(onSharesChanged)
  onSharesChangedRef.current = onSharesChanged

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    if (projectDetail) setLoadedProject(projectDetail)
  }, [projectDetail])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    setSharesLoaded(false)
    void api.listSessionShares(session.id, controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        setShares(list)
        setSharesLoaded(true)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    if (session.projectId && !projectDetail) {
      void api.project(session.projectId, controller.signal)
        .then((detail) => {
          if (!controller.signal.aborted) setLoadedProject(detail)
        })
        .catch(() => {
          // Member picker will show a hint if project detail could not be loaded.
        })
    }
    return () => controller.abort()
  }, [api, session.id, session.projectId, projectDetail])

  useEffect(() => {
    if (!sharesLoaded) return
    onSharesChangedRef.current?.(shares.some(isShareActive))
  }, [shares, sharesLoaded])

  const projectMembers = useMemo(() => {
    const ownerId = session.ownerId ?? api.currentUser?.id
    return (loadedProject?.members ?? []).filter((member) => member.user.id !== ownerId)
  }, [loadedProject?.members, session.ownerId, api.currentUser?.id])

  const snapshotCutoffs = useMemo(() => buildSnapshotCutoffOptions(events), [events])
  const effectivePermission: SessionSharePermission = contentMode === 'snapshot' ? 'read' : permission

  const unrevokedShares = useMemo(() => shares.filter((share) => !share.revokedAt), [shares])

  function toggleMember(userId: string) {
    setSelectedMemberIds((current) => {
      const next = new Set(current)
      if (next.has(userId)) next.delete(userId)
      else next.add(userId)
      return next
    })
    setSubmitError(null)
  }

  async function copyShareLink(share: SessionShare) {
    if (!share.shareToken) return
    const url = buildPublicShareUrl(origin, share.shareToken)
    try {
      await navigator.clipboard.writeText(url)
      setCopiedId(share.id)
      toast.success('已复制公开分享链接')
    } catch {
      toast.error('剪贴板不可用，请手动复制链接')
    }
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    if (scope === 'project' && audience === 'members' && selectedMemberIds.size === 0) {
      setSubmitError('请至少选择一名项目协作者。')
      return
    }
    const isUnlimitedViews = viewsMode === 'unlimited'
    let maxViews: number | undefined
    if (!isUnlimitedViews) {
      const raw = viewsMode === 'custom' ? customViews : viewsMode
      const n = Number(raw)
      if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
        setSubmitError('阅读次数上限须为 1 至 1000000 的整数。')
        return
      }
      maxViews = n
    }
    const isPermanent = expiry === 'permanent'
    const upToSequence = contentMode === 'snapshot'
      ? (cutoffValue === 'latest' ? snapshotCutoffs.latestSeq : Number(cutoffValue))
      : undefined

    const payload: SessionShareInput = {
      scope,
      ...(scope === 'project' ? { audience, ...(audience === 'members' ? { memberIds: [...selectedMemberIds] } : {}) } : {}),
      permission: effectivePermission,
      contentMode,
      ...(contentMode === 'snapshot' && upToSequence && upToSequence > 0 ? { upToSequence } : {}),
      ...(isPermanent ? { permanent: true } : { expiresInSeconds: Number(expiry) }),
      ...(isUnlimitedViews ? { unlimitedViews: true } : { maxViews }),
    }

    setSubmitting(true)
    setSubmitError(null)
    try {
      const created = await api.createSessionShare(session.id, payload)
      if (!aliveRef.current) return
      setShares((prev) => [created, ...prev.filter((item) => item.id !== created.id)])
      setSharesLoaded(true)
      setJustCreated(created)
      toast.success(created.scope === 'public' ? '已生成公开分享链接' : '已创建项目内分享')
    } catch (caught) {
      if (aliveRef.current) setSubmitError(errorMessage(caught))
    } finally {
      if (aliveRef.current) setSubmitting(false)
    }
  }

  async function handleRevoke(share: SessionShare) {
    if (revokingId) return
    setRevokingId(share.id)
    try {
      await api.revokeSessionShare(session.id, share.id)
      if (!aliveRef.current) return
      const nowIso = new Date().toISOString()
      setShares((prev) => prev.map((item) => (item.id === share.id ? { ...item, revokedAt: nowIso } : item)))
      if (justCreated?.id === share.id) setJustCreated(null)
      toast.success('已撤销分享')
    } catch (caught) {
      if (aliveRef.current) toast.error(errorMessage(caught))
    } finally {
      if (aliveRef.current) setRevokingId((current) => (current === share.id ? null : current))
    }
  }

  function shareScopeBadge(share: SessionShare): string {
    if (share.scope === 'public') return '公开链接'
    if (share.audience === 'members') return `指定 ${share.memberIds?.length ?? 0} 人`
    return '项目全员'
  }

  function shareModeBadge(share: SessionShare): string {
    if (share.contentMode === 'snapshot') return `快照 #${share.upToSequence ?? 0}`
    return share.permission === 'write' ? '实时 · 可写' : '实时 · 只读'
  }

  return (
    <Modal title="分享会话" wide close={close} preventClose={submitting}>
      <div className="dialog-body share-modal-body">
        <Notice tone="info">
          默认情况下所有会话仅你个人可见。创建分享后，协作者或持链接者将按下方规则访问。
        </Notice>

        <form className="share-modal-body" onSubmit={(event) => void handleCreate(event)}>
          <FormField className="field-block" label="分享范围" required>
            <div className="segment-control" role="group" aria-label="分享范围">
              <button
                type="button"
                className={scope === 'project' ? 'is-active' : undefined}
                aria-pressed={scope === 'project'}
                disabled={!hasProject || submitting}
                onClick={() => {
                  setScope('project')
                  setSubmitError(null)
                }}
              >
                <Users size={13} aria-hidden="true" />
                <span>项目内协作者</span>
              </button>
              <button
                type="button"
                className={scope === 'public' ? 'is-active' : undefined}
                aria-pressed={scope === 'public'}
                disabled={submitting}
                onClick={() => {
                  setScope('public')
                  setSubmitError(null)
                }}
              >
                <Globe size={13} aria-hidden="true" />
                <span>完全公开（凭链接访问，含未登录访客）</span>
              </button>
            </div>
          </FormField>

          {scope === 'project' && hasProject ? (
            <FormField className="field-block" label="可见协作者">
              <div className="segment-control" role="group" aria-label="项目可见范围">
                <button
                  type="button"
                  className={audience === 'all' ? 'is-active' : undefined}
                  aria-pressed={audience === 'all'}
                  disabled={submitting}
                  onClick={() => {
                    setAudience('all')
                    setSubmitError(null)
                  }}
                >
                  项目全体成员
                </button>
                <button
                  type="button"
                  className={audience === 'members' ? 'is-active' : undefined}
                  aria-pressed={audience === 'members'}
                  disabled={submitting}
                  onClick={() => {
                    setAudience('members')
                    setSubmitError(null)
                  }}
                >
                  指定协作者
                </button>
              </div>
              {audience === 'members' ? (
                projectMembers.length > 0 ? (
                  <div className="share-member-checklist" role="group" aria-label="选择项目协作者">
                    {projectMembers.map((member) => (
                      <label className="share-member-option" key={member.user.id}>
                        <input
                          type="checkbox"
                          checked={selectedMemberIds.has(member.user.id)}
                          disabled={submitting}
                          onChange={() => toggleMember(member.user.id)}
                        />
                        <UserAvatar user={member.user} size={20} iconSize={12} />
                        <span className="share-member-name">{member.user.name}</span>
                        <span className="role-pill">{roleLabels[member.role]}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="muted-note">当前项目暂无其他协作者可指定。</p>
                )
              ) : null}
            </FormField>
          ) : null}

          <div className="share-form-grid">
            <FormField className="field-block" label="内容范围" required>
              <SelectControl
                label="内容范围"
                value={contentMode}
                options={contentModeOptions}
                disabled={submitting}
                onChange={(next) => {
                  setContentMode(next)
                  if (next === 'snapshot') setPermission('read')
                  setSubmitError(null)
                }}
              />
            </FormField>
            <FormField className="field-block" label="访问权限" required>
              <SelectControl
                label="访问权限"
                value={effectivePermission}
                options={contentMode === 'snapshot' ? snapshotPermissionOptions : livePermissionOptions}
                disabled={submitting || contentMode === 'snapshot'}
                onChange={(next) => {
                  setPermission(next)
                  setSubmitError(null)
                }}
              />
            </FormField>
          </div>

          {contentMode === 'snapshot' ? (
            <FormField className="field-block" label="快照截止位置">
              <SelectControl
                label="快照截止位置"
                value={cutoffValue}
                options={snapshotCutoffs.options}
                disabled={submitting}
                onChange={setCutoffValue}
              />
              <span className="form-field-hint">将分享从会话开头到所选位置的全部记录，包括尚未加载的历史消息。</span>
            </FormField>
          ) : null}

          <div className="share-form-grid">
            <FormField className="field-block" label="有效期" required>
              <SelectControl
                label="有效期"
                value={expiry}
                options={expiryOptions}
                disabled={submitting}
                onChange={setExpiry}
              />
            </FormField>
            <FormField className="field-block" label="阅读次数上限" hint="按每次打开或刷新扣减">
              <SelectControl
                label="阅读次数上限"
                value={viewsMode}
                options={maxViewsOptions}
                disabled={submitting}
                onChange={(next) => {
                  setViewsMode(next)
                  setSubmitError(null)
                }}
              />
            </FormField>
          </div>

          {viewsMode === 'custom' ? (
            <FormField label="自定义阅读次数" htmlFor={customViewsId} required hint="填写 1 至 1000000 的整数">
              <input
                id={customViewsId}
                type="number"
                min={1}
                max={1_000_000}
                step={1}
                value={customViews}
                disabled={submitting}
                required
                onChange={(event) => {
                  setCustomViews(event.target.value)
                  setSubmitError(null)
                }}
              />
            </FormField>
          ) : null}

          {submitError ? <Notice tone="error">{submitError}</Notice> : null}

          {justCreated?.scope === 'public' && justCreated.shareToken ? (
            <div>
              <div className="success-line">
                <Check size={16} aria-hidden="true" />
                公开分享链接已生成
              </div>
              <FormField label="公开分享链接" htmlFor={createdUrlId}>
                <div className="token-field">
                  <input
                    id={createdUrlId}
                    readOnly
                    aria-label="公开分享链接"
                    value={buildPublicShareUrl(origin, justCreated.shareToken)}
                  />
                  <Button onClick={() => void copyShareLink(justCreated)}>
                    {copiedId === justCreated.id ? <Check size={14} /> : <Copy size={14} />}
                    {copiedId === justCreated.id ? '已复制' : '复制链接'}
                  </Button>
                </div>
              </FormField>
            </div>
          ) : null}

          <div className="dialog-actions">
            <Button variant="quiet" disabled={submitting} onClick={close}>关闭</Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              <Link2 size={14} />
              {submitting ? '正在创建…' : scope === 'public' ? '生成公开链接' : '创建项目分享'}
            </Button>
          </div>
        </form>

        <section className="share-section-divider" aria-label="已创建的分享">
          <h3 className="share-section-title">已创建的分享（{unrevokedShares.length}）</h3>
          {loadError ? <Notice tone="error">{loadError}</Notice> : null}
          {loading ? (
            <p className="muted-note" role="status">正在加载分享记录…</p>
          ) : unrevokedShares.length > 0 ? (
            <div className="flat-list">
              {unrevokedShares.map((share) => {
                const viewsLabel = `已读 ${share.viewCount}/${share.unlimitedViews ? '∞' : (share.maxViews ?? 1)}`
                const expiryLabel = share.permanent || !share.expiresAt ? '永久' : `至 ${time(share.expiresAt)}`
                const expired = isShareExpired(share)
                const exhausted = !expired && isShareExhausted(share)
                return (
                  <div className="flat-row" key={share.id}>
                    <div className="flat-row-main">
                      <div className="share-badge-row">
                        <span className="role-pill">{shareScopeBadge(share)}</span>
                        <span className="muted-tag">{shareModeBadge(share)}</span>
                        <span className="muted-tag">{viewsLabel}</span>
                        <span className="muted-tag">{expiryLabel}</span>
                        {expired ? <span className="muted-tag share-status-warn">已过期</span> : null}
                        {exhausted ? <span className="muted-tag share-status-warn">次数已满</span> : null}
                      </div>
                    </div>
                    <div className="flat-row-actions">
                      {share.scope === 'public' && share.shareToken && !expired && !exhausted ? (
                        <Button
                          variant="quiet"
                          size="sm"
                          aria-label={`复制公开链接 ${share.id}`}
                          onClick={() => void copyShareLink(share)}
                        >
                          {copiedId === share.id ? <Check size={13} /> : <Copy size={13} />}
                          复制链接
                        </Button>
                      ) : null}
                      <Button
                        variant="quiet"
                        size="sm"
                        disabled={revokingId === share.id}
                        aria-label={`撤销分享 ${share.id}`}
                        onClick={() => void handleRevoke(share)}
                      >
                        <Trash2 size={13} />撤销
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="muted-note">当前暂无分享记录，会话仅你个人可见。</p>
          )}
        </section>
      </div>
    </Modal>
  )
}
