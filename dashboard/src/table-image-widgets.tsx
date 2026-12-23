import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, ClipboardEvent, FormEvent } from 'react'
import { Check, ChevronLeft, ChevronRight, ExternalLink, ImagePlus, Link2, Trash2, Upload, X } from 'lucide-react'
import type { PlatformApi } from './api'
import { encodeFileToBase64 } from './composer-helpers'
import { ImageViewer } from './image-viewer'
import type { Asset } from './resource-contract'
import { resolveTableImageUrl } from './table-contract'
import type { PublicTableAssetScope } from './table-contract'
import { Button, Modal, Notice, Tooltip } from './ui'
import { errorMessage } from './use-platform'

export function TableImageLightboxModal({
  origin,
  refs,
  initialIndex = 0,
  columnName,
  publicScope,
  onClose,
}: {
  origin: string
  refs: readonly string[]
  initialIndex?: number
  columnName?: string
  publicScope?: PublicTableAssetScope
  onClose: () => void
}) {
  const [index, setIndex] = useState(() => Math.max(0, Math.min(initialIndex, Math.max(0, refs.length - 1))))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowLeft' && refs.length > 1) {
        event.preventDefault()
        setIndex((cur) => (cur - 1 + refs.length) % refs.length)
      } else if (event.key === 'ArrowRight' && refs.length > 1) {
        event.preventDefault()
        setIndex((cur) => (cur + 1) % refs.length)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [refs.length, onClose])

  if (refs.length === 0) return null
  const currentRef = refs[index] ?? refs[0]
  const fullUrl = resolveTableImageUrl(origin, currentRef, true, publicScope)
  const rawDownloadUrl = resolveTableImageUrl(origin, currentRef, false, publicScope)

  return (
    <div
      className="table-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={columnName ? `图片预览 · ${columnName}` : '图片预览'}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <header className="table-lightbox-topbar">
        <div className="table-lightbox-title">
          <strong>{columnName || '图片预览'}</strong>
          {refs.length > 1 ? <span className="table-lightbox-counter">{index + 1} / {refs.length}</span> : null}
          <span className="table-lightbox-ref">{currentRef}</span>
        </div>
        <div className="table-lightbox-actions">
          <a
            className="table-lightbox-link-btn"
            href={rawDownloadUrl}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>原图</span>
          </a>
          <Tooltip content="关闭预览 (Esc)">
            <button type="button" className="table-lightbox-close-btn" aria-label="关闭图片预览" onClick={onClose}>
              <X size={18} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </header>

      <div
        className="table-lightbox-stage"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        {refs.length > 1 ? (
          <button
            type="button"
            className="table-lightbox-nav is-prev"
            aria-label="上一张图片"
            onClick={() => setIndex((cur) => (cur - 1 + refs.length) % refs.length)}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        ) : null}

        <ImageViewer src={fullUrl} alt={`${columnName || '图片'} ${index + 1}`} onBackdropClick={onClose} />

        {refs.length > 1 ? (
          <button
            type="button"
            className="table-lightbox-nav is-next"
            aria-label="下一张图片"
            onClick={() => setIndex((cur) => (cur + 1) % refs.length)}
          >
            <ChevronRight size={22} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {refs.length > 1 ? (
        <footer className="table-lightbox-strip" aria-label="同单元格缩略图列表">
          {refs.map((ref, idx) => (
            <button
              key={`${ref}-${idx}`}
              type="button"
              className={`table-lightbox-strip-item${idx === index ? ' is-active' : ''}`}
              aria-label={`查看第 ${idx + 1} 张图片`}
              aria-current={idx === index ? 'true' : undefined}
              onClick={() => setIndex(idx)}
            >
              <img src={resolveTableImageUrl(origin, ref, true, publicScope)} alt="" loading="lazy" decoding="async" />
            </button>
          ))}
        </footer>
      ) : null}
    </div>
  )
}

export function TableImagePickerModal({
  api,
  projectId,
  columnName,
  initialRefs,
  onClose,
  onSave,
}: {
  api: PlatformApi
  projectId?: string
  columnName: string
  initialRefs: readonly string[]
  onClose: () => void
  onSave: (refs: string[]) => Promise<void>
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedRefs, setSelectedRefs] = useState<string[]>(() => [...initialRefs])
  const [urlInput, setUrlInput] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void api.assets(projectId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setAssets(res.assets.filter((item) => item.previewable || item.mediaType.startsWith('image/')))
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, projectId])

  async function uploadFiles(files: readonly File[]) {
    if (files.length === 0) return
    setUploading(true)
    setError(null)
    try {
      const addedIds: string[] = []
      const createdAssets: Asset[] = []
      for (const file of files) {
        const contentBase64 = await encodeFileToBase64(file)
        const created = await api.uploadAsset({
          name: file.name || `image-${Date.now()}.png`,
          contentBase64,
          ...(projectId ? { projectId } : {}),
        })
        createdAssets.push(created)
        addedIds.push(created.id)
      }
      setAssets((prev) => {
        const seen = new Set(createdAssets.map((a) => a.id))
        return [...createdAssets, ...prev.filter((a) => !seen.has(a.id))]
      })
      setSelectedRefs((prev) => {
        const next = [...prev]
        for (const id of addedIds) {
          if (!next.includes(id) && next.length < 20) next.push(id)
        }
        return next
      })
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setUploading(false)
    }
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const list = event.target.files ? Array.from(event.target.files) : []
    event.target.value = ''
    void uploadFiles(list)
  }

  function handlePaste(event: ClipboardEvent<HTMLDivElement>) {
    const files: File[] = []
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      event.preventDefault()
      void uploadFiles(files)
    }
  }

  function handleAddUrl(event: FormEvent) {
    event.preventDefault()
    const trimmed = urlInput.trim()
    if (!trimmed) return
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('图片链接需以 http:// 或 https:// 开头。')
        return
      }
    } catch {
      setError('请输入合法的 HTTP(S) 图片链接。')
      return
    }
    if (selectedRefs.length >= 20 && !selectedRefs.includes(trimmed)) {
      setError('单个单元格最多添加 20 张图片。')
      return
    }
    setSelectedRefs((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]))
    setUrlInput('')
    setError(null)
  }

  function toggleRef(ref: string) {
    setSelectedRefs((prev) => {
      if (prev.includes(ref)) return prev.filter((item) => item !== ref)
      if (prev.length >= 20) {
        setError('单个单元格最多添加 20 张图片。')
        return prev
      }
      setError(null)
      return [...prev, ref]
    })
  }

  async function submit() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave(selectedRefs)
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={`设置图片 · ${columnName}`} close={onClose} preventClose={saving || uploading}>
      <div className="dialog-body" onPaste={handlePaste}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="table-img-upload-bar">
          <span className="muted-note">支持上传本地图片、直接 Ctrl+V 粘贴截图，或填入外部图片 URL。</span>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            onChange={handleFileInput}
          />
          <Button variant="quiet" size="sm" disabled={uploading || saving} onClick={() => fileInputRef.current?.click()}>
            <Upload size={14} />{uploading ? '上传中…' : '上传本地图片'}
          </Button>
        </div>

        <form className="table-img-url-form" onSubmit={handleAddUrl}>
          <Link2 size={14} aria-hidden="true" className="muted-icon" />
          <input
            aria-label="外部图片链接"
            placeholder="粘贴 https:// 图片地址后回车添加…"
            value={urlInput}
            disabled={uploading || saving}
            onChange={(event) => setUrlInput(event.target.value)}
          />
          <Button type="submit" variant="quiet" size="sm" disabled={!urlInput.trim() || uploading || saving}>
            <ImagePlus size={14} />添加链接
          </Button>
        </form>

        {selectedRefs.length > 0 ? (
          <div className="table-img-selected-grid" aria-label="已选图片">
            {selectedRefs.map((ref) => (
              <div className="table-img-selected-card" key={ref}>
                <img src={resolveTableImageUrl(api.origin, ref, true)} alt={ref} loading="lazy" decoding="async" />
                <Tooltip content="移除此图片">
                  <button
                    type="button"
                    className="table-img-remove-btn"
                    aria-label={`移除图片 ${ref}`}
                    onClick={() => toggleRef(ref)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
            ))}
          </div>
        ) : null}

        {loading ? (
          <p className="muted-note" role="status">正在读取当前空间图片库…</p>
        ) : assets.length > 0 ? (
          <div className="table-picker-list" role="group" aria-label="空间已有图片">
            {assets.map((asset) => {
              const checked = selectedRefs.includes(asset.id)
              return (
                <label key={asset.id} className={`table-picker-item${checked ? ' is-selected' : ''}`}>
                  <input type="checkbox" checked={checked} onChange={() => toggleRef(asset.id)} />
                  <img
                    className="data-table-att-thumb"
                    src={resolveTableImageUrl(api.origin, asset.id, true)}
                    alt={asset.name}
                    loading="lazy"
                    decoding="async"
                  />
                  <span className="data-table-cell-text">{asset.name}</span>
                  <span className="table-backlink-meta">{asset.id}</span>
                </label>
              )
            })}
          </div>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={saving || uploading} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={saving || uploading} onClick={() => void submit()}>
            <Check size={14} />{saving ? '保存中…' : `保存图片（${selectedRefs.length}）`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
