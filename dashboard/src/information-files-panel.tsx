import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Archive, Check, Copy, Download, File, FolderOpen, Image, Lock, Menu, Pencil, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { canCreateProjectSession, canManageProject, encodeFileToBase64 } from './composer-helpers'
import { FormField } from './form-controls'
import { ImageViewer } from './image-viewer'
import type { Asset, LibraryLimits } from './resource-contract'
import { SelectControl } from './select-control'
import { useToast } from './toast'
import type { Project, Session, SessionEvent } from './types'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, time, Tooltip } from './ui'
import { errorMessage } from './use-platform'
import './resource-library.css'

export type InformationFilesPanelProps = {
  api: PlatformApi
  active: boolean
  project?: Project
  sessions?: readonly Session[]
  events?: Readonly<Record<string, SessionEvent[]>>
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
  onOpenDrawer?: () => void
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(1)} MB`
}

function lastUserIndex(values: readonly SessionEvent[]): number {
  for (let index = values.length - 1; index >= 0; index--) {
    if (values[index].type === 'user_message') return index
  }
  return -1
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function InformationFilesPanel({
  api,
  active,
  project,
  sessions = [],
  events = {},
  onDirtyChange,
  onBusyChange,
  onOpenDrawer,
}: InformationFilesPanelProps) {
  const toast = useToast()
  const projectId = project?.id
  const headingTitle = project ? `项目文件 · ${project.name}` : '个人文件'
  const canUpload = project ? canCreateProjectSession(project.myRole) : true
  const currentUserId = api.currentUser?.id

  function canMutateAsset(asset: Asset): boolean {
    if (!project) return true
    if (canManageProject(project.myRole)) return true
    if (canCreateProjectSession(project.myRole)) {
      return Boolean(asset.ownerId && currentUserId && asset.ownerId === currentUserId)
    }
    return false
  }

  const [assets, setAssets] = useState<Asset[]>([])
  const [limits, setLimits] = useState<LibraryLimits | null>(null)
  const [revision, setRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<Asset | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Asset | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [archive, setArchive] = useState<{ name: string; content: string; sessionId: string } | null>(null)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [discardArchive, setDiscardArchive] = useState(false)
  const [hasPendingUpload, setHasPendingUpload] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const formId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const assetsRef = useRef(assets)
  assetsRef.current = assets
  const alive = useRef(true)
  const copyTimer = useRef<number | undefined>(undefined)
  const lastUploadAttempt = useRef<{ name: string; contentBase64: string; sessionId?: string; projectId?: string } | null>(null)
  const identity = api.identityKey

  const selected = assets.find((entry) => entry.id === selectedId) ?? null
  const scopedSessions = projectId
    ? sessions.filter((session) => session.projectId === projectId)
    : sessions.filter((session) => !session.projectId && session.ownerId === currentUserId)
  const hasArchiveDraft = Boolean(archive && (archive.name.length || archive.content.length))
  const hasUnsavedWork = hasArchiveDraft || hasPendingUpload || busy

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
    }
  }, [])

  useEffect(() => {
    onDirtyChange?.(hasUnsavedWork)
  }, [hasUnsavedWork, onDirtyChange])

  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])

  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])

  useEffect(() => {
    setSelectedId(null)
    setFilter('')
    setPreview(null)
    setError(null)
    setRenameTarget(null)
    setRenameError(null)
    setDeleteTarget(null)
    setDeleteError(null)
    setArchive(null)
    setArchiveError(null)
    setDiscardArchive(false)
    lastUploadAttempt.current = null
    setHasPendingUpload(false)
  }, [projectId, identity])

  useEffect(() => {
    if (api.hasLegacyCredential) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.assets(projectId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setAssets(result.assets)
        setLimits(result.limits)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, projectId, revision])

  useEffect(() => {
    if (!selectedId) {
      setPreview(null)
      setDetailLoading(false)
      return
    }
    const entry = assetsRef.current.find((item) => item.id === selectedId)
    if (!entry || !entry.previewable) {
      setPreview(null)
      setDetailLoading(false)
      return
    }
    const controller = new AbortController()
    let objectUrl: string | undefined
    setPreview(null)
    setDetailLoading(true)
    setError(null)
    void api.assetContent(selectedId, true, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(blob.type)) {
          throw new Error('服务未返回支持的图片格式，请下载查看。')
        }
        objectUrl = URL.createObjectURL(blob)
        setPreview(objectUrl)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [api, selectedId])

  async function runAction(work: () => Promise<void>, setTargetError: (message: string | null) => void = setError) {
    if (busy) return
    setBusy(true)
    setTargetError(null)
    try {
      await work()
    } catch (caught) {
      if (alive.current && api.identityKey === identity) setTargetError(errorMessage(caught))
    } finally {
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  function upsert(asset: Asset) {
    if (!alive.current || api.identityKey !== identity) return
    setAssets((current) => [asset, ...current.filter((item) => item.id !== asset.id)])
    setSelectedId(asset.id)
  }

  async function performUpload(input: { name: string; contentBase64: string; sessionId?: string; projectId?: string }) {
    if (!alive.current || api.identityKey !== identity) {
      throw new ApiError('账户已变化，此次上传已取消。', 0, 'AUTH_CONTEXT_CHANGED')
    }
    const previous = lastUploadAttempt.current
    if (
      !previous ||
      previous.name !== input.name ||
      previous.contentBase64 !== input.contentBase64 ||
      previous.sessionId !== input.sessionId ||
      previous.projectId !== input.projectId
    ) {
      lastUploadAttempt.current = input
      setHasPendingUpload(true)
    }
    const result = await api.uploadAsset(lastUploadAttempt.current!)
    lastUploadAttempt.current = null
    setHasPendingUpload(false)
    return result
  }

  async function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || !canUpload) return
    await runAction(async () => {
      if (!limits) throw new Error('请先加载文件限制。')
      if (file.size > limits.maxAssetBytes) throw new Error(`单个文件不能超过 ${sizeLabel(limits.maxAssetBytes)}。`)
      const created = await performUpload({
        name: file.name,
        contentBase64: await encodeFileToBase64(file),
        ...(projectId ? { projectId } : {}),
      })
      upsert(created)
      if (alive.current) toast.success(project ? `已上传到「${project.name}」。` : '已上传到个人文件。')
    })
  }

  async function copyFileId(id: string) {
    try {
      await navigator.clipboard.writeText(id)
      if (!alive.current) return
      setCopiedId(id)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => { if (alive.current) setCopiedId(null) }, 2000)
      toast.success('已复制文件 ID。')
    } catch {
      if (alive.current) toast.error('剪贴板不可用，请手动复制文件 ID。')
    }
  }

  function closeArchive() {
    if (busy) return
    if (discardArchive) { setDiscardArchive(false); return }
    if (hasArchiveDraft) setDiscardArchive(true)
    else { setArchive(null); setArchiveError(null) }
  }

  const trimmedFilter = filter.trim().toLocaleLowerCase()
  const visibleAssets = trimmedFilter
    ? assets.filter((entry) => `${entry.name} ${entry.id} ${entry.mediaType}`.toLocaleLowerCase().includes(trimmedFilter))
    : assets

  return (
    <>
      <header className="module-toolbar memory-toolbar">
        {onOpenDrawer ? (
          <Button
            variant="quiet"
            className="icon-button module-context-toggle"
            aria-label="打开信息导航"
            onClick={onOpenDrawer}
          >
            <Menu size={18} />
          </Button>
        ) : null}
        <div className="memory-heading info-files-heading">
          <h1>{headingTitle}</h1>
          {project && !canUpload ? (
            <Tooltip content="你在该项目为只读成员，可查看、预览和下载文件">
              <span className="info-readonly-badge">
                <Lock size={12} aria-hidden="true" />
                只读
              </span>
            </Tooltip>
          ) : null}
        </div>
        <div className="module-toolbar-actions">
          <Button
            variant="quiet"
            className="icon-button"
            aria-label="刷新文件"
            title="刷新文件"
            disabled={busy || loading}
            onClick={() => setRevision((current) => current + 1)}
          >
            <RefreshCw size={16} />
          </Button>
          {canUpload ? (
            <>
              <Button
                size="sm"
                variant="quiet"
                disabled={busy || !limits}
                onClick={() => { setArchiveError(null); setArchive({ name: '', content: '', sessionId: '' }) }}
              >
                <Archive size={15} />保存文本产物
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy || !limits}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} />上传文件
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {error ? (
        <div className="memory-feedback">
          <Notice tone="error">
            <span>{error}</span>
            <div className="info-feedback-actions">
              <Button size="sm" variant="quiet" disabled={busy} onClick={() => setRevision((current) => current + 1)}>
                重新加载
              </Button>
              {hasPendingUpload ? (
                <>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => void runAction(async () => {
                      const input = lastUploadAttempt.current
                      if (!input) return
                      const created = await performUpload(input)
                      upsert(created)
                      toast.success(project ? `已上传到「${project.name}」。` : '已上传到个人文件。')
                    })}
                  >
                    重试上次上传
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => {
                      lastUploadAttempt.current = null
                      setHasPendingUpload(false)
                      setError(null)
                    }}
                  >
                    清除待重试记录
                  </Button>
                </>
              ) : null}
            </div>
          </Notice>
        </div>
      ) : null}

      <div className="memory-panes info-files-panes">
        <section className="memory-list info-files-list" aria-label="文件列表">
          <div className="memory-list-heading">
            <h2>文件列表</h2>
            <p className="memory-list-meta">
              {loading ? '正在加载…' : `${visibleAssets.length} 个文件`}
            </p>
          </div>
          <div className="memory-list-toolbar">
            <label className="memory-search">
              <Search size={14} aria-hidden="true" />
              <input
                aria-label="搜索文件"
                placeholder="搜索文件…"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              {filter ? (
                <Tooltip content="清空搜索">
                  <button
                    type="button"
                    className="memory-search-clear"
                    aria-label="清空搜索"
                    onClick={() => setFilter('')}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </Tooltip>
              ) : null}
            </label>
          </div>
          <div className="memory-rows">
            {visibleAssets.map((entry) => (
              <button
                type="button"
                key={entry.id}
                aria-current={entry.id === selectedId}
                className={`memory-row info-file-row${entry.id === selectedId ? ' memory-row-active' : ''}`}
                disabled={busy}
                onClick={() => setSelectedId(entry.id)}
              >
                <span className="memory-row-head">
                  {entry.previewable ? <Image size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}
                  <strong>{entry.name}</strong>
                </span>
                <span className="memory-row-meta">
                  <span>{sizeLabel(entry.size)}</span>
                  <span className="info-file-mime">{entry.mediaType}</span>
                  <time>{time(entry.updatedAt)}</time>
                </span>
              </button>
            ))}
            {!loading && !visibleAssets.length ? (
              <p className="memory-empty-note">{trimmedFilter ? '没有匹配的文件。' : '暂无文件。'}</p>
            ) : null}
          </div>
        </section>

        {selected ? (
          <div className="info-file-detail-scroll">
            <div className="info-file-detail">
              <header className="resource-detail-heading">
                <div className="info-file-detail-title">
                  <h2>{selected.name}</h2>
                  <p>{sizeLabel(selected.size)} · {selected.mediaType} · 更新于 {time(selected.updatedAt)}</p>
                  <div className="info-file-id-row">
                    <code>{selected.id}</code>
                    <Button
                      variant="quiet"
                      size="sm"
                      aria-label="复制文件 ID"
                      onClick={() => void copyFileId(selected.id)}
                    >
                      {copiedId === selected.id ? <Check size={13} /> : <Copy size={13} />}
                      {copiedId === selected.id ? '已复制' : '复制 ID'}
                    </Button>
                  </div>
                </div>
                <div className="resource-detail-actions">
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={busy}
                    onClick={() => void runAction(async () => downloadBlob(await api.assetContent(selected.id), selected.name))}
                  >
                    <Download size={15} />下载
                  </Button>
                  {canMutateAsset(selected) ? (
                    <>
                      <Button
                        variant="quiet"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setRenameError(null)
                          setRenameValue(selected.name)
                          setRenameTarget(selected)
                        }}
                      >
                        <Pencil size={14} />重命名
                      </Button>
                      <Button
                        variant="quiet"
                        className="icon-button"
                        aria-label="删除文件"
                        title="删除文件"
                        disabled={busy}
                        onClick={() => {
                          setDeleteError(null)
                          setDeleteTarget(selected)
                        }}
                      >
                        <Trash2 size={16} />
                      </Button>
                    </>
                  ) : null}
                </div>
              </header>
              {selected.sessionId ? (
                <p className="resource-provenance">
                  来源会话：{sessions.find((session) => session.id === selected.sessionId)?.title ?? '已归档会话'}
                </p>
              ) : null}
              {detailLoading ? (
                <p className="rail-hint" role="status">正在加载预览…</p>
              ) : preview ? (
                <div className="asset-image-preview">
                  <ImageViewer src={preview} alt={selected.name} />
                </div>
              ) : (
                <div className="asset-file-preview">
                  <File size={42} strokeWidth={1.2} aria-hidden="true" />
                  <p>此文件请下载查看。</p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="memory-empty">
            <div className="memory-empty-content">
              <span className="memory-empty-icon">
                <FolderOpen size={24} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <h2>{assets.length ? '选择一个文件查看详情' : project ? '暂无项目文件' : '暂无个人文件'}</h2>
              <p>
                {project
                  ? (canUpload ? '上传图片或文件与项目成员共享，可通过文件 ID 引用。' : '项目成员上传的文件将显示在这里，可在线预览或下载。')
                  : '上传图片、文件或保存会话中的文本产物。'}
              </p>
              {canUpload ? (
                <Button variant="primary" disabled={busy || !limits} onClick={() => fileInputRef.current?.click()}>
                  <Upload size={16} />上传文件
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        className="sr-only"
        aria-label="上传文件"
        tabIndex={-1}
        disabled={busy || !canUpload}
        onChange={(event) => void handleFileInput(event)}
      />

      {renameTarget ? (
        <Modal
          title="重命名文件"
          close={() => { if (!busy) { setRenameTarget(null); setRenameError(null) } }}
          preventClose={busy}
        >
          <form
            className="dialog-body"
            onSubmit={(event) => {
              event.preventDefault()
              const target = renameTarget
              const trimmed = renameValue.trim()
              if (!trimmed || trimmed === target.name) return
              void runAction(async () => {
                const updated = await api.renameAsset(target.id, trimmed, target.version)
                upsert(updated)
                if (alive.current) {
                  setRenameTarget(null)
                  setRenameError(null)
                  toast.success('已重命名文件。')
                }
              }, setRenameError)
            }}
          >
            {renameError ? <Notice tone="error">{renameError}</Notice> : null}
            <FormField label="文件名称" required htmlFor={`${formId}-rename`}>
              <input
                id={`${formId}-rename`}
                autoFocus
                value={renameValue}
                onChange={(event) => { setRenameValue(event.target.value); setRenameError(null) }}
                disabled={busy}
              />
            </FormField>
            <div className="dialog-actions">
              <Button variant="quiet" disabled={busy} onClick={() => { setRenameTarget(null); setRenameError(null) }}>
                取消
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !renameValue.trim() || renameValue.trim() === renameTarget.name}>
                {busy ? '保存中…' : '保存'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除文件？"
        description={deleteTarget ? `将永久删除「${deleteTarget.name}」，删除后无法恢复。` : undefined}
        confirmLabel="删除"
        busyLabel="删除中…"
        variant="danger"
        busy={busy}
        error={deleteError}
        onCancel={() => { if (!busy) { setDeleteTarget(null); setDeleteError(null) } }}
        onConfirm={() => {
          if (!deleteTarget) return
          const target = deleteTarget
          void runAction(async () => {
            await api.deleteAsset(target.id, target.version)
            if (!alive.current || api.identityKey !== identity) return
            setAssets((current) => current.filter((item) => item.id !== target.id))
            setSelectedId((current) => (current === target.id ? null : current))
            setDeleteTarget(null)
            setDeleteError(null)
            toast.success('已删除文件。')
          }, setDeleteError)
        }}
      />

      {archive ? (
        <Modal title="保存文本产物" wide close={closeArchive} preventClose={busy}>
          <form
            className="dialog-body archive-editor"
            onSubmit={(event) => {
              event.preventDefault()
              void runAction(async () => {
                const blob = new Blob([archive.content], { type: 'text/plain' })
                if (!limits || blob.size > limits.maxAssetBytes) throw new Error('文本产物超过单文件大小限制。')
                const saved = await performUpload({
                  name: archive.name.trim(),
                  contentBase64: await encodeFileToBase64(blob),
                  ...(archive.sessionId ? { sessionId: archive.sessionId } : {}),
                  ...(projectId ? { projectId } : {}),
                })
                upsert(saved)
                if (alive.current) {
                  setArchive(null)
                  setArchiveError(null)
                  toast.success('文本产物已保存。')
                }
              }, setArchiveError)
            }}
          >
            {archiveError ? <Notice tone="error">{archiveError}</Notice> : null}
            <FormField label="文件名称" required htmlFor={`${formId}-archive-name`}>
              <input
                id={`${formId}-archive-name`}
                autoFocus
                placeholder="例如：调研结论.md"
                value={archive.name}
                onChange={(event) => { setArchive({ ...archive, name: event.target.value }); setArchiveError(null) }}
                disabled={busy}
              />
            </FormField>
            <FormField label="来源会话">
              <SelectControl
                label="来源会话"
                value={archive.sessionId}
                options={[{ value: '', label: '不关联会话' }, ...scopedSessions.map((session) => ({ value: session.id, label: session.title }))]}
                onChange={(value) => { setArchive({ ...archive, sessionId: value }); setArchiveError(null) }}
                disabled={busy}
              />
            </FormField>
            {archive.sessionId ? (
              <Button
                variant="quiet"
                size="sm"
                disabled={busy || !(events[archive.sessionId]?.some((entry) => entry.type === 'assistant_message' || entry.type === 'assistant_delta'))}
                onClick={() => {
                  const loaded = events[archive.sessionId] ?? []
                  const lastUser = lastUserIndex(loaded)
                  setArchive({
                    ...archive,
                    content: loaded
                      .slice(lastUser + 1)
                      .filter((entry) => entry.type === 'assistant_message' || entry.type === 'assistant_delta')
                      .map((entry) => entry.text ?? '')
                      .join(''),
                  })
                  setArchiveError(null)
                }}
              >
                填入已加载的最近回复
              </Button>
            ) : null}
            {archive.sessionId && !events[archive.sessionId]?.some((entry) => entry.type === 'assistant_message' || entry.type === 'assistant_delta') ? (
              <p className="rail-hint">请先在工作区打开此会话并载入历史，或直接粘贴文本。</p>
            ) : null}
            <FormField label="文件内容" required htmlFor={`${formId}-archive-content`}>
              <textarea
                id={`${formId}-archive-content`}
                placeholder="粘贴要保存的文本内容"
                value={archive.content}
                onChange={(event) => { setArchive({ ...archive, content: event.target.value }); setArchiveError(null) }}
                disabled={busy}
              />
            </FormField>
            <div className="dialog-actions">
              <Button variant="quiet" disabled={busy} onClick={closeArchive}>取消</Button>
              <Button type="submit" variant="primary" disabled={busy || !archive.name.trim() || !archive.content.trim()}>
                {busy ? '保存中…' : '保存文件'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      <DiscardConfirmDialog
        open={Boolean(archive && discardArchive && active)}
        title="放弃未保存的产物？"
        description="关闭后将清除当前产物草稿。"
        cancelLabel="继续编辑"
        confirmLabel="放弃草稿"
        onCancel={() => setDiscardArchive(false)}
        onConfirm={() => {
          setArchive(null)
          setDiscardArchive(false)
          setArchiveError(null)
          lastUploadAttempt.current = null
          setHasPendingUpload(false)
        }}
      />
    </>
  )
}
