import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Camera, Check, Copy, Globe, Link2, Trash2, Users } from 'lucide-react'
import type { PlatformApi } from './api'
import { buildPublicTableShareUrl } from './table-contract'
import type {
  TableShare,
  TableShareAudience,
  TableShareContentMode,
  TableShareInput,
  TableShareMode,
  TableSharePermission,
  TableSnapshot,
  TableSummary,
} from './table-contract'
import type { Member, ProjectRole } from './types'
import { Button, Modal, Notice, time } from './ui'
import { FormField } from './form-controls'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { UserAvatar } from './user-avatar'
import { useToast } from './toast'
import { errorMessage } from './use-platform'
import './session-sharing.css'

const roleLabels: Record<ProjectRole, string> = { owner: '所有者', admin: '管理员', editor: '编辑者', viewer: '查看者' }

const expiryOptions: ChoiceOption<string>[] = [
  { value: '3600', label: '1 小时' },
  { value: '86400', label: '1 天' },
  { value: '604800', label: '7 天' },
  { value: '2592000', label: '30 天' },
  { value: 'permanent', label: '永久有效' },
]

const maxViewsOptions: ChoiceOption<string>[] = [
  { value: 'unlimited', label: '无限制' },
  { value: '1', label: '1 次' },
  { value: '10', label: '10 次' },
  { value: '100', label: '100 次' },
  { value: 'custom', label: '自定义次数…' },
]

const contentModeOptions: ChoiceOption<TableShareContentMode>[] = [
  { value: 'live', label: '实时数据（同步后续增删改）' },
  { value: 'snapshot', label: '静态快照（锁定历史版本 · 只读）' },
]

const livePermissionOptions: ChoiceOption<TableSharePermission>[] = [
  { value: 'read', label: '只读查看' },
  { value: 'write', label: '协作编辑（可新增与修改行）' },
]

const snapshotPermissionOptions: ChoiceOption<TableSharePermission>[] = [
  { value: 'read', label: '只读查看（快照固定只读）' },
]

function isShareExpired(share: TableShare): boolean {
  if (share.permanent || !share.expiresAt) return false
  const ts = Date.parse(share.expiresAt)
  return Number.isFinite(ts) && ts <= Date.now()
}

function isShareExhausted(share: TableShare): boolean {
  return !share.unlimitedViews && share.maxViews > 0 && share.viewCount >= share.maxViews
}

export function TableShareModal({
  api,
  table,
  origin,
  currentUserId,
  members = [],
  onClose,
}: {
  api: PlatformApi
  table: TableSummary
  origin: string
  currentUserId?: string
  members?: readonly Member[]
  onClose: () => void
}) {
  const toast = useToast()
  const hasProject = table.scope === 'project' && Boolean(table.projectId)
  const projectMembers = useMemo(
    () => members.filter((member) => member.user.id !== currentUserId),
    [members, currentUserId],
  )

  const [mode, setMode] = useState<TableShareMode>(hasProject ? 'project' : 'public')
  const [audience, setAudience] = useState<TableShareAudience>('all')
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(() => new Set())
  const [contentMode, setContentMode] = useState<TableShareContentMode>('live')
  const [permission, setPermission] = useState<TableSharePermission>('read')
  const [expiry, setExpiry] = useState('604800')
  const [viewsMode, setViewsMode] = useState('unlimited')
  const [customViews, setCustomViews] = useState('20')

  const [shares, setShares] = useState<TableShare[]>([])
  const [snapshots, setSnapshots] = useState<TableSnapshot[]>([])
  const [selectedSnapshotId, setSelectedSnapshotId] = useState('')
  const [snapshotName, setSnapshotName] = useState('')
  const [creatingSnapshot, setCreatingSnapshot] = useState(false)

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [justCreated, setJustCreated] = useState<TableShare | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const customViewsId = useId()
  const createdUrlId = useId()
  const snapshotInputId = useId()
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    void Promise.all([
      api.listTableShares(table.id, controller.signal),
      api.listTableSnapshots(table.id, controller.signal),
    ])
      .then(([loadedShares, loadedSnapshots]) => {
        if (controller.signal.aborted || !aliveRef.current) return
        setShares(loadedShares)
        setSnapshots(loadedSnapshots)
        if (loadedSnapshots.length > 0) {
          setSelectedSnapshotId((current) => current || loadedSnapshots[0].id)
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted && aliveRef.current) setLoadError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted && aliveRef.current) setLoading(false)
      })
    return () => controller.abort()
  }, [api, table.id])

  const effectivePermission: TableSharePermission = contentMode === 'snapshot' ? 'read' : permission
  const unrevokedShares = useMemo(() => shares.filter((item) => !item.revokedAt), [shares])
  const snapshotOptions = useMemo<ChoiceOption<string>[]>(
    () =>
      snapshots.map((snap) => ({
        value: snap.id,
        label: `${snap.name}（${snap.rowCount.toLocaleString('zh-CN')} 行 · ${time(snap.createdAt)}）`,
      })),
    [snapshots],
  )

  function toggleMember(userId: string) {
    setSelectedMemberIds((prev) => {
      const next = new Set(prev)
      if (next.has(userId)) next.delete(userId)
      else next.add(userId)
      return next
    })
  }

  async function copyShareLink(share: TableShare) {
    if (!share.shareToken) return
    const link = buildPublicTableShareUrl(origin, share.shareToken)
    try {
      await navigator.clipboard.writeText(link)
      setCopiedId(share.id)
      toast.success('已复制公开表格分享链接')
      window.setTimeout(() => {
        if (aliveRef.current) setCopiedId((cur) => (cur === share.id ? null : cur))
      }, 2000)
    } catch {
      toast.error('无法写入剪贴板，请手动复制链接。')
    }
  }

  async function handleCreateSnapshot() {
    if (creatingSnapshot) return
    const trimmed = snapshotName.trim() || `${table.name} 快照 ${new Date().toLocaleDateString('zh-CN')}`
    setCreatingSnapshot(true)
    setSubmitError(null)
    try {
      const created = await api.createTableSnapshot(table.id, trimmed)
      if (!aliveRef.current) return
      setSnapshots((prev) => [created, ...prev.filter((item) => item.id !== created.id)])
      setSelectedSnapshotId(created.id)
      setSnapshotName('')
      toast.success(`已创建快照「${created.name}」`)
    } catch (caught) {
      if (aliveRef.current) setSubmitError(errorMessage(caught))
    } finally {
      if (aliveRef.current) setCreatingSnapshot(false)
    }
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    if (mode === 'project' && audience === 'members' && selectedMemberIds.size === 0) {
      setSubmitError('请至少选择一名项目协作者。')
      return
    }
    if (contentMode === 'snapshot' && !selectedSnapshotId) {
      setSubmitError('请先选择或创建一个静态快照。')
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

    const payload: TableShareInput = {
      mode,
      ...(mode === 'project'
        ? { audience, ...(audience === 'members' ? { memberIds: [...selectedMemberIds] } : {}) }
        : {}),
      contentMode,
      ...(contentMode === 'snapshot' ? { snapshotId: selectedSnapshotId } : {}),
      permission: effectivePermission,
      ...(isPermanent ? { permanent: true } : { expiresInSeconds: Number(expiry) }),
      ...(isUnlimitedViews ? { unlimitedViews: true } : { maxViews }),
    }

    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await api.createTableShare(table.id, payload)
      if (!aliveRef.current) return
      setShares((prev) => [res.share, ...prev.filter((item) => item.id !== res.share.id)])
      setJustCreated(res.share)
      toast.success(res.share.mode === 'public' ? '已生成公开分享链接' : '已创建项目内分享')
    } catch (caught) {
      if (aliveRef.current) setSubmitError(errorMessage(caught))
    } finally {
      if (aliveRef.current) setSubmitting(false)
    }
  }

  async function handleRevoke(share: TableShare) {
    if (revokingId) return
    setRevokingId(share.id)
    try {
      await api.revokeTableShare(table.id, share.id)
      if (!aliveRef.current) return
      const nowIso = new Date().toISOString()
      setShares((prev) => prev.map((item) => (item.id === share.id ? { ...item, revokedAt: nowIso } : item)))
      if (justCreated?.id === share.id) setJustCreated(null)
      toast.success('已撤销表格分享')
    } catch (caught) {
      if (aliveRef.current) toast.error(errorMessage(caught))
    } finally {
      if (aliveRef.current) setRevokingId((cur) => (cur === share.id ? null : cur))
    }
  }

  function shareScopeBadge(share: TableShare): string {
    if (share.mode === 'public') return '公开链接'
    if (share.audience === 'members') return `指定 ${share.memberIds?.length ?? 0} 人`
    return '项目全员'
  }

  function shareModeBadge(share: TableShare): string {
    if (share.contentMode === 'snapshot') {
      const snap = snapshots.find((item) => item.id === share.snapshotId)
      return snap ? `快照 · ${snap.name}` : `快照 ${share.snapshotId ?? ''}`
    }
    return share.permission === 'write' ? '实时 · 可编辑' : '实时 · 只读'
  }

  return (
    <Modal title={`分享表格 · ${table.name}`} wide close={onClose} preventClose={submitting || creatingSnapshot}>
      <div className="dialog-body share-modal-body">
        <form className="share-modal-body" onSubmit={(event) => void handleCreate(event)}>
          <FormField className="field-block" label="分享范围" required>
            <div className="segment-control" role="group" aria-label="分享范围">
              <button
                type="button"
                className={mode === 'project' ? 'is-active' : undefined}
                aria-pressed={mode === 'project'}
                disabled={!hasProject || submitting}
                onClick={() => {
                  setMode('project')
                  setSubmitError(null)
                }}
              >
                <Users size={13} aria-hidden="true" />
                <span>项目内协作者</span>
              </button>
              <button
                type="button"
                className={mode === 'public' ? 'is-active' : undefined}
                aria-pressed={mode === 'public'}
                disabled={submitting}
                onClick={() => {
                  setMode('public')
                  setSubmitError(null)
                }}
              >
                <Globe size={13} aria-hidden="true" />
                <span>公开链接（凭链接访问）</span>
              </button>
            </div>
          </FormField>

          {mode === 'project' && hasProject ? (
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
            <FormField className="field-block" label="内容模式" required>
              <SelectControl
                label="内容模式"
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
            <FormField className="field-block" label="选择或新建快照" required>
              {snapshotOptions.length > 0 ? (
                <SelectControl
                  label="选择已有快照"
                  value={selectedSnapshotId}
                  options={snapshotOptions}
                  disabled={submitting || creatingSnapshot}
                  onChange={setSelectedSnapshotId}
                />
              ) : (
                <p className="muted-note">尚无静态快照，请在下方立即创建一个。</p>
              )}
              <div className="table-snapshot-creator">
                <input
                  id={snapshotInputId}
                  aria-label="新快照名称"
                  placeholder="输入快照名称，例如：Q2 结账冻结版"
                  value={snapshotName}
                  disabled={submitting || creatingSnapshot}
                  onChange={(event) => setSnapshotName(event.target.value)}
                />
                <Button variant="quiet" size="sm" disabled={submitting || creatingSnapshot} onClick={() => void handleCreateSnapshot()}>
                  <Camera size={14} />{creatingSnapshot ? '生成快照中…' : '创建新快照'}
                </Button>
              </div>
            </FormField>
          ) : null}

          <div className="share-form-grid">
            <FormField className="field-block" label="有效期" required>
              <SelectControl label="有效期" value={expiry} options={expiryOptions} disabled={submitting} onChange={setExpiry} />
            </FormField>
            <FormField className="field-block" label="阅读次数上限" hint="按每次打开扣减">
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
            <FormField label="自定义阅读次数" htmlFor={customViewsId} required>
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

          {justCreated?.mode === 'public' && justCreated.shareToken ? (
            <div>
              <div className="success-line">
                <Check size={16} aria-hidden="true" />
                公开表格分享链接已生成
              </div>
              <FormField label="公开分享链接" htmlFor={createdUrlId}>
                <div className="token-field">
                  <input
                    id={createdUrlId}
                    readOnly
                    aria-label="公开分享链接"
                    value={buildPublicTableShareUrl(origin, justCreated.shareToken)}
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
            <Button variant="quiet" disabled={submitting} onClick={onClose}>关闭</Button>
            <Button type="submit" variant="primary" disabled={submitting || creatingSnapshot}>
              <Link2 size={14} />
              {submitting ? '正在创建…' : mode === 'public' ? '生成公开链接' : '创建项目分享'}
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
                const viewsLabel = `已读 ${share.viewCount}/${share.unlimitedViews ? '∞' : (share.maxViews || 1)}`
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
                      {share.mode === 'public' && share.shareToken && !expired && !exhausted ? (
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
            <p className="muted-note">当前暂无分享记录。</p>
          )}
        </section>
      </div>
    </Modal>
  )
}
