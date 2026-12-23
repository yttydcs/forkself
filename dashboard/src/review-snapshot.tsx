import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Camera, ExternalLink, History, ImagePlus, Monitor, RefreshCw } from 'lucide-react'
import type { Asset } from './resource-contract'
import type { PlatformApi } from './api'
import { encodeFileToBase64, formatAttachmentSize, MAX_ATTACHMENT_BYTES } from './composer-helpers'
import type { MessageAttachment } from './types'
import { Button, Modal, Notice } from './ui'
import './review-snapshot.css'

export type ReviewSnapshotTarget = {
  api: PlatformApi
  sessionId: string
  projectId?: string
  onReady: (file: MessageAttachment) => void
}

type ReviewSnapshotProps = ReviewSnapshotTarget & {
  sourceUrl?: string
  sourceName?: string
  web?: boolean
  inline?: boolean
}

const formats = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp']])
const sizeLimit = `${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB`

export function reviewSnapshotSource(value?: string) {
  if (!value || !/^https?:\/\//i.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url
  } catch { return undefined }
}

// Re-encode only the visible frame. Original filenames, metadata and animation
// frames must never become part of a shared snapshot.
function drawFrame(source: CanvasImageSource, width: number, height: number) {
  if (!width || !height) throw new Error('没有读到画面，请重新截图。')
  if (width * height > 32 * 1024 * 1024) throw new Error('截图分辨率过高，请裁剪后再试。')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('浏览器无法处理截图，请更换浏览器后重试。')
  context.drawImage(source, 0, 0)
  return canvas
}

async function readFrame(file: File) {
  if (!formats.has(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 图片。')
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error(`图片超过 ${sizeLimit}，请裁剪后再试。`)
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('无法读取图片，请重新选择。') })
  try {
    return drawFrame(bitmap, bitmap.width, bitmap.height)
  } finally {
    bitmap.close()
  }
}

async function captureFrame(signal: AbortSignal) {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  const video = document.createElement('video')
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const track of stream.getTracks()) track.stop()
    video.srcObject = null
  }
  let timer: number | undefined
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', stop, { once: true })
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('未收到画面，请重试或直接粘贴截图。')), 8000)
      }),
    ])
    signal.throwIfAborted()
    return drawFrame(video, video.videoWidth, video.videoHeight)
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    stop()
  }
}

async function snapshotBlob(signal: AbortSignal, file?: File) {
  const canvas = file ? await readFrame(file) : await captureFrame(signal)
  signal.throwIfAborted()
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file?.type ?? 'image/png', 0.96))
  if (!blob || !formats.has(blob.type)) throw new Error('截图生成失败，请换一张图片重试。')
  if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error(`截图超过 ${sizeLimit}，请裁剪后再试。`)
  return blob
}

export function ReviewSnapshotButton(props: ReviewSnapshotProps) {
  const [open, setOpen] = useState(false)
  return <>
    <Button variant="quiet" size="sm" aria-haspopup="dialog" aria-label="截图标注"
      title={props.web || props.sourceUrl ? '截图标注页面' : '截图标注'} className={props.inline ? 'review-snapshot-inline' : undefined}
      onClick={event => { event.stopPropagation(); setOpen(true) }}>
      <Camera size={props.inline ? 14 : 15} aria-hidden />{!props.inline && <span>{props.web ? '截图标注页面' : '截图标注'}</span>}
    </Button>
    {open && createPortal(
      <SnapshotDialog key={JSON.stringify([props.sessionId, props.projectId, props.sourceUrl, props.sourceName])}
        {...props} close={() => setOpen(false)} />, document.body,
    )}
  </>
}

function SessionPictures({ api, sessionId, projectId, onReady }: ReviewSnapshotTarget) {
  const [files, setFiles] = useState<Asset[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api.assets(projectId, controller.signal).then(({ assets }) => {
      if (!controller.signal.aborted) setFiles(assets.filter(file => file.sessionId === sessionId &&
        file.projectId === projectId && (!file.ownerId || file.ownerId === api.currentUser?.id) &&
        file.previewable && formats.has(file.mediaType)))
    }, err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '无法加载会话图片。')
    })
    return () => controller.abort()
  }, [api, sessionId, projectId])
  if (error) return <Notice tone="error">{error}</Notice>
  if (!files?.length) return <span role="status" className="field-hint">{files ? '此会话没有已上传的图片。' : '正在加载…'}</span>
  return <div className="review-snapshot-history">
    {files.map(({ id, name, mediaType, size, createdAt }) => (
      <Button key={id} size="sm" variant="quiet" onClick={() => onReady({ assetId: id, name, mediaType, size, previewable: true })}>
        <span>{name}</span><small>{new Date(createdAt).toLocaleString()}</small>
      </Button>
    ))}
  </div>
}

function SnapshotDialog({ api, sessionId, projectId, sourceUrl, sourceName, web, onReady, close }: ReviewSnapshotProps & { close: () => void }) {
  const [history, setHistory] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const operation = useRef<AbortController | null>(null)
  const attempt = useRef<Parameters<PlatformApi['uploadAsset']>[0] | null>(null)
  const [preview, setPreview] = useState<{ url: string; blob: Blob }>()
  const [busy, setBusy] = useState<'reading' | 'uploading'>()
  const [error, setError] = useState('')
  const source = reviewSnapshotSource(sourceUrl)
  const isWeb = web || !!source
  const canCapture = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  const [identity] = useState(() => api.identityKey)
  useEffect(() => () => operation.current?.abort(), [])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])

  async function prepare(file?: File) {
    if (operation.current) return
    setHistory(false)
    const request = new AbortController()
    operation.current = request
    attempt.current = null
    setBusy('reading')
    setError('')
    setPreview(undefined)
    try {
      const blob = await snapshotBlob(request.signal, file)
      if (!request.signal.aborted) setPreview({ blob, url: URL.createObjectURL(blob) })
    } catch (caught) {
      if (!request.signal.aborted) setError(caught instanceof DOMException
        ? '未能截取画面。你可以重新授权，或直接粘贴截图。'
        : caught instanceof Error ? caught.message : '截图失败，请重试。')
    } finally {
      operation.current = null
      setBusy(undefined)
    }
  }

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (event.target instanceof Element && event.target !== document.body && !input.current?.closest('dialog')?.contains(event.target)) return
      const files = event.clipboardData?.files
      if (!files?.length) return
      event.preventDefault()
      event.stopPropagation()
      if (operation.current) return
      if (files.length !== 1) {
        setPreview(undefined)
        attempt.current = null
        setError('请一次粘贴一张图片。')
      } else void prepare(files[0])
    }
    document.addEventListener('paste', paste, true)
    return () => document.removeEventListener('paste', paste, true)
  }, [])

  async function upload() {
    if (!preview || operation.current) return
    const request = new AbortController()
    operation.current = request
    setBusy('uploading')
    setError('')
    try {
      // The API uses the input object's identity to deduplicate retries.
      attempt.current ??= {
        sessionId, projectId, name: `截图-${Date.now()}.${formats.get(preview.blob.type)}`,
        contentBase64: await encodeFileToBase64(preview.blob),
      }
      request.signal.throwIfAborted()
      if (api.identityKey !== identity) throw new Error('账号已变化，请关闭后重新选择截图。')
      const asset = await api.uploadAsset(attempt.current, request.signal)
      if (request.signal.aborted) return
      if (api.identityKey !== identity || asset.sessionId !== sessionId || asset.projectId !== projectId) {
        throw new Error('截图归属与当前会话不一致，请重新打开会话后检查。')
      }
      if (!asset.previewable || !formats.has(asset.mediaType)) throw new Error('截图已上传，但平台无法预览，请更换图片格式。')
      onReady({ assetId: asset.id, name: asset.name, mediaType: asset.mediaType, size: asset.size, previewable: asset.previewable })
      close()
    } catch (caught) {
      if (!request.signal.aborted) setError(caught instanceof Error ? caught.message : '上传失败，请重试。')
    } finally {
      operation.current = null
      setBusy(undefined)
    }
  }

  return <Modal title={history ? '本会话图片' : '截图标注'} close={close} preventClose={busy === 'uploading'} wide>
    <div className="dialog-body review-snapshot" aria-busy={!!busy}>
      <input hidden type="file" ref={input} aria-label="选择截图文件" accept={[...formats.keys()].join(',')} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void prepare(file)
      }} />
      {history ? <SessionPictures api={api} sessionId={sessionId} projectId={projectId} onReady={file => {
        if (api.identityKey !== identity) return setError('账号已变化，请关闭后重新打开。')
        onReady(file)
        close()
      }} /> : <>
        <div className="review-snapshot-stage" aria-live="polite">
          {preview ? <>
            <img src={preview.url} alt="待上传的截图" onError={() => {
              setPreview(undefined)
              setError('无法预览截图，请换一张图片重试。')
            }} />
            <span className="field-hint">本地预览 · {formatAttachmentSize(preview.blob.size)}</span>
          </> : busy ? <span role="status">正在获取截图…</span> : <>
            {source && !source.search && !source.hash
              ? <a href={source.href} target="_blank" rel="noopener noreferrer" className="review-snapshot-source">
                  {source.host} <ExternalLink size={13} aria-hidden />
                </a>
              : (source || sourceName) && <span className="review-snapshot-source">{source?.host ?? sourceName}</span>}
            {isWeb && <span>{canCapture
              ? '先打开网页，停在要标注的位置。仅截取当前画面。'
              : '先打开网页，截下要标注的画面。'}</span>}
            <div className="review-snapshot-tools">
              {canCapture && <Button data-modal-autofocus={isWeb || undefined} onClick={() => void prepare()}>
                <Monitor size={15} aria-hidden />截取窗口或标签页
              </Button>}
              <Button data-modal-autofocus={!isWeb || !canCapture || undefined} onClick={() => input.current?.click()}>
                <ImagePlus size={15} aria-hidden />选择图片
              </Button>
            </div>
            <span className="field-hint">也可直接粘贴截图 · PNG、JPEG、WebP · 不超过 {sizeLimit}</span>
          </>}
        </div>
        <span className="field-hint">
          {projectId ? '截图将上传到项目资源，项目成员可见。' : '截图将上传到你的个人资源。'}
          请先检查敏感信息。对外分享需另行操作。
        </span>
      </>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="dialog-actions">
        <Button className="dialog-actions-start" variant="quiet" size="sm" disabled={!!busy} onClick={() => {
          setError('')
          if (preview) {
            attempt.current = null
            setPreview(undefined)
          } else setHistory(value => !value)
        }}>
          {preview ? <><RefreshCw size={14} aria-hidden />更换截图</> : history
            ? <><ArrowLeft size={14} aria-hidden />返回</>
            : <><History size={14} aria-hidden />本会话图片</>}
        </Button>
        <Button disabled={busy === 'uploading'} onClick={close}>取消</Button>
        {!history && <Button variant="primary" disabled={!preview || !!busy} onClick={() => void upload()}>
          {busy === 'uploading' ? '上传中…' : '上传并标注'}
        </Button>}
      </div>
    </div>
  </Modal>
}
