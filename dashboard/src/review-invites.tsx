import { useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, Globe, Link2, Link2Off, UserCheck, Users } from 'lucide-react'
import type { PlatformApi } from './api'
import type { ReviewInvite, ReviewInviteInput, ReviewOwner, ReviewPermission } from './attachment-review-contract'
import { roleLabels } from './composer-helpers'
import { FormField } from './form-controls'
import { SelectControl } from './select-control'
import type { Member } from './types'
import { Button, Modal, Notice, SegmentedControl } from './ui'
import { errorMessage } from './use-platform'
import { UserAvatar } from './user-avatar'
import './session-sharing.css'
import './review-invites.css'

type Props = {
  api: PlatformApi
  target: ReviewOwner
  projectId?: string
  invites: readonly ReviewInvite[]
  refresh: () => void
  close: () => void
  loading?: boolean
  error?: string
}

type Audience = 'all' | 'members' | 'public'
const hours = [1, 24, 168, 720, 0] as const
const expiryOptions = hours.map(h => ({ value: String(h), label: h === 0 ? '永久有效' : h <= 24 ? `${h} 小时` : `${h / 24} 天` }))
const viewOptions = [
  { value: 'unlimited', label: '不限次数' },
  { value: '1', label: '1 次' },
  { value: '10', label: '10 次' },
  { value: '50', label: '50 次' },
  { value: 'custom', label: '自定义' },
]

function MemberPicker({ api, projectId, selected, onChange, disabled }: {
  api: PlatformApi
  projectId: string
  selected: string[]
  onChange: (ids: string[]) => void
  disabled: boolean
}) {
  const [members, setMembers] = useState<Member[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [filter, setFilter] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api.project(projectId, controller.signal).then(detail => {
      if (controller.signal.aborted) return
      if (detail.project.id !== projectId) throw new Error('加载的成员不属于当前项目。')
      setMembers(detail.members.filter(member => member.user.id !== api.currentUser?.id))
    }).catch(err => {
      if (!controller.signal.aborted) setError(errorMessage(err))
    })
    return () => controller.abort()
  }, [api, projectId, attempt])

  if (error) return <Notice tone="error">{error} <Button size="sm" onClick={() => {
    setError('')
    setAttempt(v => v + 1)
  }}>重试</Button></Notice>
  if (!members) return <p className="muted-note" role="status">正在加载项目成员…</p>
  if (!members.length) return <p className="muted-note">当前项目暂无其他成员。</p>
  const query = filter.trim().toLowerCase()
  const visible = query ? members.filter(({ user }) => [user.name, user.email].some(text => text?.toLowerCase().includes(query))) : members
  return <div className="form-field" role="group" aria-label="选择项目成员">
    {members.length > 8 && <input type="search" aria-label="搜索项目成员" placeholder="搜索姓名或邮箱"
      disabled={disabled} value={filter} onChange={e => setFilter(e.target.value)} />}
    <div className="share-member-checklist">
      {!visible.length && <p className="muted-note">没有匹配的成员。</p>}
      {visible.map(({ user, role }) => {
        const checked = selected.includes(user.id)
        return <label key={user.id} className="share-member-option">
          <input type="checkbox" checked={checked} disabled={disabled || (!checked && selected.length >= 256)}
            onChange={() => onChange(checked ? selected.filter(id => id !== user.id) : [...selected, user.id])} />
          <UserAvatar user={user} size={20} iconSize={13} />
          <span className="share-member-name" title={user.email}>{user.name}</span>
          <span className="role-pill">{roleLabels[role]}</span>
        </label>
      })}
    </div>
    <span className="form-field-hint">{selected.length ? `已选 ${selected.length} 人` : '请至少选择一名项目成员'}{selected.length === 256 && '，已达上限'}</span>
  </div>
}

function audienceLabel(invite: ReviewInvite) {
  if (invite.scope === 'public') return '持链接者'
  return invite.audience === 'members' ? `指定 ${invite.memberIds.length} 人` : '项目全员'
}

function accessLabel(invite: ReviewInvite) {
  return invite.contentMode === 'snapshot' ? '只读快照' : invite.permission === 'comment' ? '可标注' : '实时只读'
}

function unavailableReason(invite: ReviewInvite) {
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) return '已过期'
  if (invite.maxViews && invite.viewCount >= invite.maxViews) return '次数已用完'
}

export function ReviewInvites(props: Props) {
  const { target, projectId, api } = props
  return <InvitePanel key={JSON.stringify([target.sessionId, target.assetId, projectId, api.identityKey])} {...props} />
}

function InvitePanel({ api, target, projectId, invites, refresh, close, loading = false, error: loadError }: Props) {
  const customViewsId = useId()
  const linkId = useId()
  const body = useRef<HTMLDivElement>(null)
  const retried = useRef(false)
  const [audience, setAudience] = useState<Audience>(projectId ? 'all' : 'public')
  const [memberIds, setMemberIds] = useState<string[]>([])
  const [contentMode, setContentMode] = useState<ReviewInviteInput['contentMode']>('live')
  const [permission, setPermission] = useState<ReviewPermission>('view')
  const [expiresInHours, setExpiry] = useState<ReviewInviteInput['expiresInHours']>(168)
  const [views, setViews] = useState('unlimited')
  const [custom, setCustom] = useState('')
  const [link, setLink] = useState<{ invite: ReviewInvite; url: string; copied?: boolean; synced?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (loading || loadError || !retried.current) return
    retried.current = false
    if (document.activeElement === document.body) {
      body.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"], button:not(:disabled)')?.focus()
    }
  }, [loading, loadError])

  // A newly created link is absent until the owner's first refresh. Once
  // observed, its disappearance means another device has revoked it.
  const listed = link && invites.find(invite => invite.id === link.invite.id)
  useEffect(() => {
    if (!link) return
    if (listed ? unavailableReason(listed) : link.synced) setLink(undefined)
    else if (listed && !link.synced) setLink({ ...link, synced: true })
  }, [link, listed])

  const snapshot = contentMode === 'snapshot'
  const maxViews = views === 'unlimited' ? undefined : Number(views === 'custom' ? custom : views)
  const invalidLimit = maxViews !== undefined && (!Number.isInteger(maxViews) || maxViews < 1 || maxViews > 1_000_000)
  const missingMember = audience === 'members' && !memberIds.length

  async function update(revokeId?: string) {
    if (pending.current || (!revokeId && (invalidLimit || missingMember))) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      if (revokeId) {
        await api.revokeReviewInvite(target, revokeId, controller.signal)
        if (controller.signal.aborted) return
        if (link?.invite.id === revokeId) setLink(undefined)
      } else {
        const input: ReviewInviteInput = {
          ...(audience === 'public' ? { scope: 'public' } : { scope: 'project', audience }),
          ...(audience === 'members' ? { memberIds } : {}),
          contentMode, permission: snapshot ? 'view' : permission, expiresInHours,
          ...(maxViews === undefined ? {} : { maxViews }),
        }
        const result = await api.createReviewInvite(target, input, controller.signal)
        if (controller.signal.aborted) return
        const url = new URL(window.location.pathname, window.location.origin)
        url.searchParams.set('preview', 'review')
        url.hash = 'review=' + encodeURIComponent(result.token)
        setMemberIds([])
        setLink({ invite: result.invite, url: url.href })
      }
      refresh()
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err))
    } finally {
      pending.current = null
      setBusy(false)
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setLink(value => value?.url === url ? { ...value, copied: true } : value)
      setError('')
    } catch {
      setError('浏览器未允许复制，请选中链接后手动复制。')
    }
  }

  return (
    <Modal title="分享预览" wide close={close} preventClose={busy}>
      <div className="dialog-body share-modal-body review-invites" ref={body}>
        {loadError && <Notice tone="error">
          {loadError} <Button size="sm" disabled={busy} onClick={() => { retried.current = true; refresh() }}>重试</Button>
        </Notice>}
        {loading && !loadError && <span role="status">正在加载分享设置…</span>}
        {!loading && <>
          {link ? <>
            <div className="success-line" role="status">
              <Check size={16} aria-hidden />
              链接已创建 · {audienceLabel(link.invite)} · {accessLabel(link.invite)}
            </div>
            <FormField label="邀请链接" htmlFor={linkId}>
              <div className="token-field">
                <input id={linkId} aria-label="邀请链接" readOnly value={link.url} onFocus={e => e.currentTarget.select()} />
                <Button disabled={busy} onClick={() => void copy(link.url)}>
                  {link.copied ? <Check size={14} /> : <Copy size={14} />}
                  {link.copied ? '已复制' : '复制'}
                </Button>
              </div>
              <span className="form-field-hint">请先复制链接。关闭后只能撤销或重新创建。</span>
            </FormField>
          </> : <>
            <Notice tone="info">
              {audience === 'public' ? '任何持链接的人都能访问，无需登录。' : '仅限所选范围内的项目成员登录后访问。'}
              只分享此文件和标注，聊天记录保持私密。
            </Notice>
            {projectId && <FormField label="分享范围" className="field-block">
              <SegmentedControl<Audience> inline={false} ariaLabel="分享范围" value={audience}
                options={[
                  { value: 'all', label: <><Users size={13} aria-hidden />项目全员</>, disabled: busy },
                  { value: 'members', label: <><UserCheck size={13} aria-hidden />指定成员</>, disabled: busy },
                  { value: 'public', label: <><Globe size={13} aria-hidden />持链接者</>, disabled: busy },
                ]}
                onChange={value => {
                  if (value !== audience) setMemberIds([])
                  setAudience(value)
                  setError('')
                }} />
              {audience === 'members' && <MemberPicker api={api} projectId={projectId}
                selected={memberIds} onChange={setMemberIds} disabled={busy} />}
            </FormField>}
            <div className="share-form-grid">
              <FormField className="field-block" label="内容范围">
                <SelectControl<ReviewInviteInput['contentMode']> label="内容范围" value={contentMode} disabled={busy}
                  options={[{ value: 'live', label: '实时同步' }, { value: 'snapshot', label: '静态快照' }]}
                  onChange={value => { setContentMode(value); if (value === 'snapshot') setPermission('view') }} />
              </FormField>
              <FormField className="field-block" label="链接权限">
                <SelectControl<ReviewPermission> label="链接权限" value={permission} disabled={busy || snapshot}
                  options={[{ value: 'view', label: '仅查看' }, { value: 'comment', label: '可标注' }]} onChange={setPermission} />
              </FormField>
            </div>
            {snapshot && <p className="muted-note">快照仅供查看，标注保留在创建链接时的状态。</p>}
            <div className="share-form-grid">
              <FormField className="field-block" label="有效期">
                <SelectControl label="链接有效期" value={String(expiresInHours)} disabled={busy} options={expiryOptions}
                  onChange={value => {
                    const next = hours.find(h => String(h) === value)
                    if (next !== undefined) setExpiry(next)
                  }} />
              </FormField>
              <FormField className="field-block" label="阅读次数上限">
                <SelectControl label="阅读次数上限" value={views} disabled={busy} options={viewOptions} onChange={setViews} />
              </FormField>
            </div>
            {views === 'custom' && <FormField label="自定义阅读次数" htmlFor={customViewsId}
              error={invalidLimit && custom ? '阅读次数上限须为 1 至 1000000 的整数。' : undefined}>
              <input id={customViewsId} type="number" min={1} max={1_000_000} step={1} required inputMode="numeric"
                placeholder="输入 1 至 1000000 的整数" disabled={busy} aria-invalid={invalidLimit && !!custom}
                value={custom} onChange={e => setCustom(e.target.value)} />
            </FormField>}
            {maxViews !== undefined && <p className="muted-note">每次打开或刷新页面都会扣减一次，所有人共用此上限。</p>}
          </>}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="dialog-actions">
            <Button variant="quiet" disabled={busy} onClick={close}>关闭</Button>
            {link
              ? <Button disabled={busy} onClick={() => { setLink(undefined); setError('') }}>创建其他链接</Button>
              : <Button variant="primary" disabled={busy || invalidLimit || missingMember} onClick={() => void update()}>
                  <Link2 size={14} />创建{permission === 'view' ? '只读' : '标注'}链接
                </Button>}
          </div>
          {invites.length > 0 && <section className="share-section-divider" aria-label="已创建的分享">
            <h3 className="share-section-title">已创建的分享（{invites.length}）</h3>
            <div className="flat-list">
              {invites.map(invite => {
                const reason = unavailableReason(invite)
                return <div key={invite.id} className="flat-row">
                  <div className="flat-row-main">
                    <div className="share-badge-row" id={`${linkId}-${invite.id}`}>
                      <span className="role-pill">{audienceLabel(invite)}</span>
                      <span className="muted-tag">{accessLabel(invite)}</span>
                      <span className="muted-tag">已打开 {invite.viewCount}{invite.maxViews ? ` / ${invite.maxViews}` : ''} 次</span>
                      <span className={reason ? 'muted-tag share-status-warn' : 'muted-tag'}>
                        {reason ?? (invite.expiresAt ? `${new Date(invite.expiresAt).toLocaleString()} 到期` : '永久有效')}
                      </span>
                      <span className="muted-note">{invite.id.slice(-6)}</span>
                    </div>
                  </div>
                  <div className="flat-row-actions">
                    <Button size="sm" variant="quiet" disabled={busy} onClick={() => void update(invite.id)}
                      aria-describedby={`${linkId}-${invite.id}`}>
                      <Link2Off size={13} />撤销
                    </Button>
                  </div>
                </div>
              })}
            </div>
          </section>}
        </>}
      </div>
    </Modal>
  )
}
