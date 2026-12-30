import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Camera, ChevronRight, ExternalLink, ImageOff, ImagePlus, Images, Monitor, RefreshCw, X } from 'lucide-react'
import type { StillImage } from './preview-drafts'
import { cropReviewImage } from './review-crop'
import type { Asset } from './resource-contract'
import { sessionAttachmentUrl, type PlatformApi } from './api'
import { encodeFileToBase64, formatAttachmentSize, MAX_ATTACHMENT_BYTES } from './composer-helpers'
import type { HtmlElementReader } from './html-elements'
import type { ReviewRegion } from './attachment-review-contract'
import { stableElements } from './web-capture'
import type { MessageAttachment } from './types'
import { Button, Modal, Notice, Tooltip, useFloatingPosition } from './ui'
import './chat-resource-card.css'
import './review-snapshot.css'

export type ReviewSnapshotTarget = {
  api: PlatformApi
  sessionId: string
  projectId?: string
  onReady: (file: MessageAttachment) => void
  onOpenWebsite?: (url: string) => void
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

type SnapshotCapture = {
  readElements?: HtmlElementReader
  isCurrent?: () => boolean
  options: DisplayMediaStreamOptions
  prepare: (track: MediaStreamTrack) => Promise<void>
}

async function captureFrame(signal: AbortSignal, capture?: SnapshotCapture) {
  const readElements = capture?.readElements
  const stream = await navigator.mediaDevices.getDisplayMedia(capture?.options ?? { video: true, audio: false })
  const video = document.createElement('video')
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const track of stream.getTracks()) track.stop()
    video.srcObject = null
  }
  let timer: number | undefined
  let abort: (() => void) | undefined
  try {
    signal.throwIfAborted()
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => {
        stop()
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      timer = window.setTimeout(() => reject(new Error('未收到画面，请重试或直接粘贴截图。')), 8000)
    })
    async function start() {
      // A region capture must be cropped before the video can see even its first frame.
      if (capture) await capture.prepare(stream.getVideoTracks()[0])
      if (stopped) return
      const before = readElements && await readElements(signal)
      signal.throwIfAborted()
      if (stopped) return
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      await video.play()
      return before
    }
    const before = await Promise.race([start(), interrupted])
    signal.throwIfAborted()
    if (capture?.isCurrent && !capture.isCurrent()) throw new Error('预览视图已变化，请重新定格。')
    const canvas = drawFrame(video, video.videoWidth, video.videoHeight)
    stop()
    const elements = readElements
      ? stableElements(before ?? null, before ? await readElements(signal) : null, canvas)
      : undefined
    return { canvas, elements }
  } finally {
    window.clearTimeout(timer)
    if (abort) signal.removeEventListener('abort', abort)
    stop()
  }
}

async function snapshotBlob(signal: AbortSignal, input?: File | SnapshotCapture) {
  const { canvas, elements } = input instanceof File
    ? { canvas: await readFrame(input), elements: undefined }
    : await captureFrame(signal, input)
  signal.throwIfAborted()
  const type = input instanceof File ? input.type : 'image/png'
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.96))
  if (!blob || !formats.has(blob.type)) throw new Error('截图生成失败，请换一张图片重试。')
  if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error(`截图超过 ${sizeLimit}，请裁剪后再试。`)
  return { blob, elements }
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

function PictureRow({ file, url, select }: { file: Asset; url: string; select: () => void }) {
  const [failed, setFailed] = useState(false)
  const generated = /^截图-\d{13}\.(png|jpe?g|webp)$/i.test(file.name)
  const created = new Date(file.createdAt)
  const time = created.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const date = created.toLocaleDateString('zh-CN', {
    year: created.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric',
  })
  return <button type="button" className="session-artifacts-item" title={file.name} onClick={select}>
    <span className="session-picture-thumb">
      {failed ? <ImageOff size={16} aria-label="缩略图加载失败" /> :
        <img alt="" loading="lazy" decoding="async" src={url} onError={() => setFailed(true)} />}
    </span>
    <span className="session-artifacts-item-body">
      <span className="session-artifacts-item-title">{generated ? '截图 ' + time : file.name}</span>
      <span className="session-artifacts-item-meta">
        <time dateTime={file.createdAt}>{date}{!generated && ' ' + time}</time> · {formatAttachmentSize(file.size)}
      </span>
    </span>
    <ChevronRight size={14} aria-hidden />
  </button>
}

function SessionPictures({ api, sessionId, projectId, onReady }: ReviewSnapshotTarget) {
  const [files, setFiles] = useState<Asset[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api.assets(projectId, controller.signal).then(({ assets }) => {
      if (!controller.signal.aborted) setFiles(assets.filter(file => file.sessionId === sessionId &&
        file.projectId === projectId && (!file.ownerId || file.ownerId === api.currentUser?.id) &&
        file.previewable && formats.has(file.mediaType)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)))
    }, err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '无法加载会话图片。')
    })
    return () => controller.abort()
  }, [api, sessionId, projectId, attempt])
  if (error) return <div className="session-picture-state" role="alert">
    {error}
    <Button variant="quiet" size="sm" onClick={() => { setError(''); setAttempt(value => value + 1) }}>重试</Button>
  </div>
  if (!files?.length) return <div role="status" className="session-picture-state">
    {files ? <><Images size={19} aria-hidden />本会话还没有图片</> : '正在加载图片…'}
  </div>
  return <div className="session-artifacts-list">
    {files.map(file => <PictureRow key={file.id} file={file}
      url={sessionAttachmentUrl(api.origin, sessionId, file.id) + '/review/content?preview=1'}
      select={() => onReady({ assetId: file.id, name: file.name, mediaType: file.mediaType, size: file.size, previewable: true })} />)}
  </div>
}

export function SessionPicturesButton({ disabled, labeled, ...target }: ReviewSnapshotTarget & {
  disabled: boolean
  labeled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const id = useId()
  function close(restoreFocus: boolean) {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }
  const { host, position, prepareHost } = useFloatingPosition({
    open, triggerRef, popupRef, align: labeled ? 'start' : 'end', preferredSide: labeled ? 'above' : 'below', onClose: close,
  })
  const visible = open && !!position
  useEffect(() => {
    if (!visible) return
    popupRef.current?.focus({ preventScroll: true })
    // A click inside a cross-origin iframe does not reach the outer document.
    const dismiss = () => setOpen(false)
    window.addEventListener('blur', dismiss)
    return () => window.removeEventListener('blur', dismiss)
  }, [visible])
  return <>
    <Tooltip content="本会话图片" disabled={open || labeled}>
      <button type="button" ref={triggerRef} className={'button button-quiet button-sm ' + (labeled ? 'dialog-actions-start' : 'icon-button')}
        aria-label="本会话图片" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        disabled={disabled} onClick={() => {
          if (!open) prepareHost()
          setOpen(!open)
        }}>
        <Images size={15} aria-hidden />{labeled && '本会话图片'}
      </button>
    </Tooltip>
    {open && host && createPortal(
      <div ref={popupRef} id={id} className="session-artifacts-popover session-pictures" role="dialog" aria-label="本会话图片"
        tabIndex={-1} style={{ left: position?.left, top: position?.top, maxHeight: position?.maxHeight, visibility: visible ? 'visible' : 'hidden' }}
        onBlur={event => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== triggerRef.current) close(false)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close(true)
          }
        }}>
        <div className="session-artifacts-head">
          <span className="session-artifacts-head-title">本会话图片</span>
          <Button variant="quiet" size="sm" className="icon-button" aria-label="关闭图片列表" onClick={() => close(true)}><X size={14} /></Button>
        </div>
        <SessionPictures {...target} onReady={file => { close(true); target.onReady(file) }} />
      </div>, host)}
  </>
}

export function useReviewSnapshot({ api, sessionId, projectId, onReady }: ReviewSnapshotTarget,
  workspace?: { image?: StillImage }) {
  const operation = useRef<AbortController | null>(null)
  const attempt = useRef<Parameters<PlatformApi['uploadAsset']>[0] | null>(null)
  const [preview, setPreview] = useState<StillImage | undefined>(workspace?.image)
  const [busy, setBusy] = useState<'reading' | 'uploading' | 'cropping'>()
  const [error, setError] = useState('')
  const [identity] = useState(() => api.identityKey)
  useEffect(() => () => operation.current?.abort(), [])
  const managed = !!workspace
  useEffect(() => () => { if (preview && !managed) URL.revokeObjectURL(preview.url) }, [preview, managed])

  function reset(message = '') {
    if (operation.current) return
    attempt.current = null
    setPreview(undefined)
    setError(message)
  }

  async function prepare(input?: File | SnapshotCapture) {
    if (operation.current) return
    // Cancelling a tab picker should leave the previous local draft available.
    if (input && (!(input instanceof File) || managed)) setError('')
    else reset()
    const request = new AbortController()
    operation.current = request
    setBusy('reading')
    try {
      const { blob, elements } = await snapshotBlob(request.signal, input)
      if (request.signal.aborted) return
      attempt.current = null
      setPreview({ blob, elements, url: URL.createObjectURL(blob), capturedAt: new Date() })
      return true
    } catch (caught) {
      if (!request.signal.aborted) setError(caught instanceof DOMException
        ? '未能截取画面。你可以重新授权，或直接粘贴截图。'
        : caught instanceof Error ? caught.message : '截图失败，请重试。')
    } finally {
      operation.current = null
      setBusy(undefined)
    }
  }

  async function crop(region: ReviewRegion) {
    if (!preview || operation.current) return
    const request = new AbortController()
    operation.current = request
    setBusy('cropping')
    setError('')
    try {
      const blob = await cropReviewImage(preview.blob, region, request.signal)
      if (request.signal.aborted) return
      attempt.current = null
      // Cropping changes every coordinate. Do not keep labels from excluded pixels.
      setPreview({ blob, url: URL.createObjectURL(blob), capturedAt: preview.capturedAt })
      return true
    } catch (caught) {
      if (!request.signal.aborted) setError(caught instanceof Error ? caught.message : '裁剪失败，请重试。')
    } finally {
      operation.current = null
      setBusy(undefined)
    }
  }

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
      attempt.current = null
      setPreview(undefined)
    } catch (caught) {
      if (!request.signal.aborted) setError(caught instanceof Error ? caught.message : '上传失败，请重试。')
    } finally {
      operation.current = null
      setBusy(undefined)
    }
  }

  return { preview, busy, error, identity, prepare, reset, upload, crop, dismissError: () => setError('') }
}

export function SnapshotDialog({ api, sessionId, projectId, sourceUrl, sourceName, web, onReady, close, onImage }: ReviewSnapshotProps & {
  close: () => void
  onImage?: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const source = reviewSnapshotSource(sourceUrl)
  const isWeb = web || !!source
  const canCapture = !onImage && typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  const { preview, busy, error, identity, prepare, reset, upload } = useReviewSnapshot({
    api, sessionId, projectId, onReady: file => { onReady(file); close() },
  })

  function choose(file: File) {
    if (onImage) {
      onImage(file)
      close()
    } else void prepare(file)
  }

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (event.target instanceof Element && event.target !== document.body && !input.current?.closest('dialog')?.contains(event.target)) return
      const files = event.clipboardData?.files
      if (!files?.length) return
      event.preventDefault()
      event.stopPropagation()
      if (files.length !== 1) reset('请一次粘贴一张图片。')
      else choose(files[0])
    }
    document.addEventListener('paste', paste, true)
    return () => document.removeEventListener('paste', paste, true)
  }, [])

  return <Modal title={onImage ? '添加截图' : '截图标注'} close={close} preventClose={busy === 'uploading'} wide={!!preview}>
    <div className="dialog-body review-snapshot" aria-busy={!!busy}>
      <input hidden type="file" ref={input} aria-label="选择截图文件" accept={[...formats.keys()].join(',')} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) choose(file)
      }} />
      <div className="review-snapshot-stage" aria-live="polite">
        {preview ? <>
          <img src={preview.url} alt="待上传的截图"
            onError={() => reset('无法预览截图，请换一张图片重试。')} />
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
      {error && <Notice tone="error">{error}</Notice>}
      {!onImage && <div className="dialog-actions">
        {preview ? <Button className="dialog-actions-start" variant="quiet" size="sm" disabled={!!busy} onClick={() => reset()}>
          <RefreshCw size={14} aria-hidden />更换截图
        </Button> : <SessionPicturesButton api={api} sessionId={sessionId} projectId={projectId} labeled disabled={!!busy}
          onReady={file => {
            if (api.identityKey !== identity) return reset('账号已变化，请关闭后重新打开。')
            onReady(file)
            close()
          }} />}
        <Button disabled={busy === 'uploading'} onClick={close}>取消</Button>
        <Button variant="primary" disabled={!preview || !!busy} onClick={() => void upload()}>
          {busy === 'uploading' ? '上传中…' : '上传并标注'}
        </Button>
      </div>}
    </div>
  </Modal>
}
