import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { Camera, RotateCcw, Trash2, Upload, UserRound } from 'lucide-react'
import type { User } from './types'
import { Modal, Notice, Tooltip } from './ui'
import { UIButton } from '@/components/ui'
import { useToast } from './toast'
import { errorMessage } from './use-platform'
import { isSafeAvatarUrl, UserAvatar } from './user-avatar'

const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const MAX_SOURCE_BYTES = 10 * 1024 * 1024
const MAX_OUTPUT_BYTES = 128 * 1024
const OUTPUT_SIZE = 256
const STAGE_SIZE = 220

type LoadedImage = {
  src: string
  width: number
  height: number
  element: HTMLImageElement
}

function clampOffset(offset: number, naturalLength: number, coverScale: number, zoom: number): number {
  const rendered = naturalLength * coverScale * zoom
  const maxOffset = Math.max(0, (rendered - STAGE_SIZE) / 2)
  return Math.max(-maxOffset, Math.min(maxOffset, offset))
}

function base64DecodedSize(dataUrl: string): number {
  const idx = dataUrl.indexOf(',')
  if (idx < 0) return Number.POSITIVE_INFINITY
  const b64 = dataUrl.slice(idx + 1)
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((b64.length * 3) / 4) - padding
}

function renderCroppedAvatar(image: LoadedImage, zoom: number, offsetX: number, offsetY: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = OUTPUT_SIZE
  canvas.height = OUTPUT_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前浏览器不支持头像裁切，请换用现代浏览器重试。')

  const coverScale = Math.max(STAGE_SIZE / image.width, STAGE_SIZE / image.height)
  const ratio = OUTPUT_SIZE / STAGE_SIZE
  const drawWidth = image.width * coverScale * zoom * ratio
  const drawHeight = image.height * coverScale * zoom * ratio
  const dx = (OUTPUT_SIZE - drawWidth) / 2 + offsetX * ratio
  const dy = (OUTPUT_SIZE - drawHeight) / 2 + offsetY * ratio

  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.clearRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE)
  ctx.drawImage(image.element, dx, dy, drawWidth, drawHeight)

  const candidates: Array<[string, number | undefined]> = [
    ['image/webp', 0.86],
    ['image/webp', 0.72],
    ['image/jpeg', 0.86],
    ['image/jpeg', 0.7],
    ['image/png', undefined],
  ]
  for (const [mime, quality] of candidates) {
    const dataUrl = quality === undefined ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality)
    if (isSafeAvatarUrl(dataUrl) && base64DecodedSize(dataUrl) <= MAX_OUTPUT_BYTES) {
      return dataUrl
    }
  }
  throw new Error('裁切后的头像仍超过 128 KB 限制，请更换一张图片重试。')
}

export function AvatarEditorModal({
  user,
  onSave,
  close,
}: {
  user: User
  onSave: (avatar: string) => Promise<void>
  close: () => void
}) {
  const toast = useToast()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const zoomId = useId()
  const dragStateRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [loaded, setLoaded] = useState<LoadedImage | null>(null)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragOver, setDragOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const url = loaded?.src
    return () => {
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
    }
  }, [loaded])

  function loadFile(file: File | undefined) {
    if (!file) return
    if (!ACCEPTED_TYPES.has(file.type)) {
      setError('仅支持 PNG、JPG 或 WebP 格式的图片。')
      return
    }
    if (file.size <= 0 || file.size > MAX_SOURCE_BYTES) {
      setError('图片大小须小于 10 MB。')
      return
    }
    setError(null)
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(objectUrl)
        setError('无法读取该图片尺寸，请更换图片。')
        return
      }
      setLoaded({ src: objectUrl, width: img.naturalWidth, height: img.naturalHeight, element: img })
      setZoom(1)
      setOffset({ x: 0, y: 0 })
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      setError('无法解析该图片文件，请确认文件未损坏。')
    }
    img.src = objectUrl
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    loadFile(event.target.files?.[0])
    event.target.value = ''
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragOver(false)
    if (busy) return
    loadFile(event.dataTransfer.files?.[0])
  }

  const coverScale = loaded ? Math.max(STAGE_SIZE / loaded.width, STAGE_SIZE / loaded.height) : 1

  function updateZoom(nextZoom: number) {
    setZoom(nextZoom)
    if (!loaded) return
    setOffset((current) => ({
      x: clampOffset(current.x, loaded.width, coverScale, nextZoom),
      y: clampOffset(current.y, loaded.height, coverScale, nextZoom),
    }))
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!loaded || busy || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragStateRef.current
    if (!drag || !loaded || drag.pointerId !== event.pointerId) return
    setOffset({
      x: clampOffset(drag.originX + (event.clientX - drag.startX), loaded.width, coverScale, zoom),
      y: clampOffset(drag.originY + (event.clientY - drag.startY), loaded.height, coverScale, zoom),
    })
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragStateRef.current?.pointerId === event.pointerId) {
      dragStateRef.current = null
    }
  }

  async function saveAvatar() {
    if (!loaded || busy) return
    setBusy(true)
    setError(null)
    try {
      const dataUrl = renderCroppedAvatar(loaded, zoom, offset.x, offset.y)
      await onSave(dataUrl)
      toast.success('头像已更新')
      close()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function removeAvatar() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await onSave('')
      toast.success('已恢复默认头像')
      close()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="更换头像" close={() => { if (!busy) close() }} preventClose={busy}>
      <div className="dialog-body avatar-editor">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          aria-label="选择头像图片"
          onChange={handleFileChange}
        />

        <div
          className={`avatar-stage-wrap${dragOver ? ' is-drag-over' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          {loaded ? (
            <div
              className="avatar-crop-stage"
              role="application"
              aria-label="拖动调整头像显示位置"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
            >
              <img
                src={loaded.src}
                alt="新头像预览"
                draggable={false}
                style={{
                  width: loaded.width * coverScale,
                  height: loaded.height * coverScale,
                  transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              className="avatar-empty-stage"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              {isSafeAvatarUrl(user.avatar) ? (
                <UserAvatar user={user} size={96} />
              ) : (
                <span className="avatar-empty-icon"><UserRound size={36} strokeWidth={1.4} aria-hidden="true" /></span>
              )}
              <span className="avatar-empty-prompt"><Upload size={14} aria-hidden="true" />点击选择或拖入图片</span>
              <span className="field-hint">支持 PNG / JPG / WebP，自动裁切为正方形</span>
            </button>
          )}
        </div>

        {loaded ? (
          <div className="avatar-controls">
            <div className="avatar-zoom-row">
              <label htmlFor={zoomId}>缩放</label>
              <input
                id={zoomId}
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                disabled={busy}
                onChange={(event) => updateZoom(Number(event.target.value))}
              />
              <span className="avatar-zoom-value">{Math.round(zoom * 100)}%</span>
            </div>
            <div className="avatar-secondary-actions">
              <UIButton variant="ghost" size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} />重新选择
              </UIButton>
              <UIButton variant="ghost" size="sm" disabled={busy} onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }) }}>
                <RotateCcw size={14} />重置位置
              </UIButton>
            </div>
          </div>
        ) : null}

        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="dialog-actions">
          {user.avatar ? (
            <UIButton
              variant="ghost"
              size="sm"
              className="dialog-actions-start"
              disabled={busy}
              onClick={() => void removeAvatar()}
            >
              <Trash2 size={14} />移除头像
            </UIButton>
          ) : null}
          <UIButton variant="ghost" disabled={busy} onClick={close}>取消</UIButton>
          <UIButton variant="default" disabled={busy || !loaded} onClick={() => void saveAvatar()}>
            {busy ? '正在保存…' : '保存头像'}
          </UIButton>
        </div>
      </div>
    </Modal>
  )
}

export function AccountProfileHeader({
  user,
  fallbackHost,
  canEditAvatar,
  onEditAvatar,
  actions,
}: {
  user?: User
  fallbackHost: string
  canEditAvatar: boolean
  onEditAvatar?: () => void
  actions?: ReactNode
}) {
  return (
    <div className="account-profile">
      <div className="account-profile-identity">
        {canEditAvatar && onEditAvatar ? (
          <Tooltip content="点击更换头像">
            <button
              type="button"
              className="account-avatar-trigger"
              aria-label="更换头像"
              onClick={onEditAvatar}
            >
              {isSafeAvatarUrl(user?.avatar) ? (
                <UserAvatar user={user} size={60} />
              ) : (
                <span className="account-avatar-placeholder"><UserRound size={26} strokeWidth={1.5} aria-hidden="true" /></span>
              )}
              <span className="account-avatar-badge" aria-hidden="true"><Camera size={11} /></span>
            </button>
          </Tooltip>
        ) : (
          <span className="account-avatar-static">
            <UserRound size={26} strokeWidth={1.5} aria-hidden="true" />
          </span>
        )}
        <div className="account-profile-meta">
          <h2>{user?.name ?? '管理令牌直连'}</h2>
          <p>{user?.email ?? fallbackHost}</p>
        </div>
      </div>
      {(canEditAvatar && onEditAvatar) || actions ? (
        <div className="account-profile-actions">
          {canEditAvatar && onEditAvatar ? (
            <UIButton variant="outline" size="sm" onClick={onEditAvatar}>
              <Camera size={13} aria-hidden="true" />更换头像
            </UIButton>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  )
}
