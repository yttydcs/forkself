import { useLayoutEffect, useMemo, useRef } from 'react'
import { htmlElementChannel } from './html-elements'
import type { PreviewSurface } from './preview-capture-context'
import { isolatedHtmlDocument, previewPermissions } from './isolated-html-document'

type Position = { x: number; y: number }
type PreviewProps = {
  source: string
  inactive?: boolean
  registerCapture?: (surface: PreviewSurface | null) => void
  scrollToPosition?: Position
  onScrollPosition?: (x: number, y: number) => void
  onTextSelection?: (selection: Position & { text: string } | null) => void
}

function validPosition(value: object): value is Position {
  return 'x' in value && typeof value.x === 'number' && Math.abs(value.x) <= 100_000_000 &&
    'y' in value && typeof value.y === 'number' && Math.abs(value.y) <= 100_000_000
}

function sendScroll(port: MessagePort | undefined, position?: Position) {
  if (port && position && validPosition(position)) port.postMessage({ x: position.x, y: position.y })
}

export function IsolatedHtmlPreview(props: PreviewProps) {
  const { source, inactive = false, scrollToPosition, registerCapture } = props
  const srcDoc = useMemo(() => isolatedHtmlDocument(source), [source])
  const frame = useRef<HTMLIFrameElement>(null)
  const port = useRef<MessagePort | undefined>(undefined)
  const elements = useRef<ReturnType<typeof htmlElementChannel> | undefined>(undefined)
  const latest = useRef(props)

  useLayoutEffect(() => { latest.current = props })
  function disconnect() {
    elements.current?.cancel()
    elements.current = undefined
    port.current?.close()
    port.current = undefined
  }

  useLayoutEffect(() => disconnect, [source])
  useLayoutEffect(() => {
    const element = frame.current
    if (!registerCapture || !element) return
    let active = true
    registerCapture({
      element,
      readElements: signal => active && elements.current ? elements.current.read(signal) : Promise.resolve(null),
    })
    return () => {
      active = false
      elements.current?.cancel()
      registerCapture(null)
    }
  }, [source, registerCapture])
  useLayoutEffect(() => { sendScroll(port.current, scrollToPosition) }, [scrollToPosition])
  useLayoutEffect(() => {
    // WebKit can keep typing into a focused nested input after iframe.blur().
    // Shift focus to the host only if a toolbar control hasn't already taken it.
    const element = frame.current
    if (inactive && element && element.ownerDocument.activeElement === element) {
      element.parentElement?.focus({ preventScroll: true })
    }
  }, [inactive])

  function connect() {
    disconnect()
    const wrapper = frame.current?.contentWindow
    if (!frame.current || !wrapper?.length) return
    const { port1, port2 } = new MessageChannel()
    port.current = port1
    elements.current = htmlElementChannel(frame.current, port1)
    // Treat even messages on this preview's private channel as untrusted.
    port1.onmessage = ({ data }: MessageEvent<unknown>) => {
      const element = frame.current
      if (port.current !== port1 || !element || !data || typeof data !== 'object' || !('type' in data)) return
      const { onScrollPosition, onTextSelection, inactive } = latest.current
      if (data.type === 'elements') {
        elements.current?.receive(data)
        return
      }
      if (data.type === 'clear') {
        if (!inactive) onTextSelection?.(null)
        return
      }
      if (!validPosition(data)) return
      const { x, y } = data
      if (data.type === 'scroll') {
        onScrollPosition?.(Math.max(0, Math.round(x)), Math.max(0, Math.round(y)))
      } else if (!inactive && data.type === 'selection' && 'text' in data && typeof data.text === 'string' &&
        data.text.length <= 1002 && Array.from(data.text).length <= 501 && data.text.trim() && !data.text.includes('\0')) {
        onTextSelection?.({
          text: data.text, x: Math.max(0, Math.min(element.clientWidth, x)), y: Math.max(0, Math.min(element.clientHeight, y)),
        })
      }
    }
    // Opaque origins require "*". Send the inner frame only scroll offsets
    // or a numbered snapshot request through its private channel.
    wrapper[0].postMessage('preview', '*', [port2])
    sendScroll(port1, latest.current.scrollToPosition)
  }

  return <div tabIndex={-1} style={{ width: '100%', height: '100%' }}
    onWheel={inactive ? event => {
      if (event.ctrlKey || event.metaKey || event.buttons) return
      // While marking, the frame is inert. Relay only scroll distances, never
      // pointer coordinates, keys or other input into the prototype.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientHeight : 1
      const delta = { x: event.deltaX * unit, y: event.deltaY * unit }
      if (validPosition(delta)) port.current?.postMessage({ ...delta, relative: true })
    } : undefined}>
    <iframe ref={frame} title="HTML 交互预览" className="isolated-html-preview"
      sandbox="allow-scripts" allow={previewPermissions} referrerPolicy="no-referrer"
      inert={inactive} tabIndex={inactive ? -1 : undefined}
      style={{ display: 'block', width: '100%', height: '100%', border: 0, background: 'white', pointerEvents: inactive ? 'none' : undefined }}
      onLoad={connect} srcDoc={srcDoc} />
  </div>
}
