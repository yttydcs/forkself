import { useEffect, useRef, useState } from 'react'
import './device-inline-image.css'

type Props = {
  name: string
  label?: string
  load: (name: string, signal: AbortSignal) => Promise<string>
}

// Only the authenticated loader supplies this value. Never use the Markdown
// destination as an image source, even when it resembles a server URL.
function supportedSource(value: string) {
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(value)) return true
  const url = new URL(value, document.baseURI)
  if (/^\/[^/\\]/.test(value)) return url.origin === location.origin
  return /^https?:\/\//i.test(value) && !url.username && !url.password &&
    /^\/api\/v1\/sessions\/[\w.-]+\/attachments\/[\w.-]+$/.test(url.pathname)
}

function useImageVisibility() {
  const target = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const node = target.current!
    let intersecting = false
    const update = () => setVisible(intersecting && document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', update)
    if (typeof IntersectionObserver === 'undefined') {
      const measure = () => {
        const rect = node.getBoundingClientRect()
        intersecting = rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
        update()
      }
      measure()
      window.addEventListener('scroll', measure, true)
      window.addEventListener('resize', measure)
      return () => {
        window.removeEventListener('scroll', measure, true)
        window.removeEventListener('resize', measure)
        document.removeEventListener('visibilitychange', update)
      }
    }
    const observer = new IntersectionObserver(entries => {
      intersecting = entries.at(-1)?.isIntersecting ?? false
      update()
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return { target, visible }
}

export function DeviceInlineImage({ name, label, load }: Props) {
  const { target, visible } = useImageVisibility()
  const [src, setSrc] = useState<string | null>()
  const [zoomed, setZoomed] = useState(false)
  const latestLoad = useRef(load)
  useEffect(() => { latestLoad.current = load }, [load])
  useEffect(() => {
    if (!visible || src !== undefined) return
    const controller = new AbortController()
    const { signal } = controller
    let pending = true
    // Wait for StrictMode's first cleanup before starting work on the device.
    queueMicrotask(async () => {
      if (signal.aborted || document.visibilityState !== 'visible') return
      try {
        const url = await latestLoad.current(name, signal)
        if (!signal.aborted) setSrc(supportedSource(url) ? url : null)
      } catch {
        if (!signal.aborted) setSrc(null)
      } finally {
        pending = false
      }
    })
    return () => { if (pending) controller.abort() }
  }, [visible, name, src])

  const alt = label || name
  return (
    <span ref={target} className="device-inline-image">
      {src ? (
        <button type="button" className="markdown-image-link" aria-pressed={zoomed}
          title={zoomed ? '适应窗口' : '查看原始大小'}
          onClick={event => { event.preventDefault(); event.stopPropagation(); setZoomed(value => !value) }}>
          <img className="markdown-preview-image" alt={alt} src={src} referrerPolicy="no-referrer" onError={() => setSrc(null)} />
        </button>
      ) : src === null ? (
        <span className="device-image-placeholder">
          <span role="alert">{alt} 加载失败</span>
          <button type="button" className="markdown-file-link" aria-label={`重试加载 ${alt}`}
            onClick={event => { event.preventDefault(); event.stopPropagation(); setSrc(undefined) }}>重试</button>
        </span>
      ) : (
        <span role="status" className="device-image-placeholder">{alt} · {visible ? '正在加载图片…' : '等待显示图片'}</span>
      )}
    </span>
  )
}
