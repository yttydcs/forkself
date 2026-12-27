import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isolatedHtmlDocument, previewPermissions } from './isolated-html-document'

type PluginProps = {
  html: string
  bytes: Uint8Array
  name: string
  mime: string
  title: string
}

// Install before the plugin. Keep the channel and its one-time proof out of
// the plugin's DOM, and dispatch locally so a navigation cannot retarget it.
function pluginBridge(proof: string) {
  return `
  document.currentScript.remove()
  const dispatch = window.dispatchEvent.bind(window)
  const PreviewEvent = MessageEvent
  let port, failed = false
  function fail() {
    failed = true
    port?.postMessage('error')
  }
  addEventListener('error', fail)
  addEventListener('unhandledrejection', fail)
  addEventListener('pagehide', () => port?.close())
  addEventListener('message', event => {
    if (port || !event.isTrusted || event.source !== parent.parent ||
        event.data !== 'forkself.connect' || !event.ports[0]) return
    event.stopImmediatePropagation()
    port = event.ports[0]
    port.onmessageerror = fail
    port.onmessage = ({ data }) => {
      dispatch(new PreviewEvent('message', { data }))
      if (!failed) port.postMessage('delivered')
    }
    port.postMessage(failed ? 'error' : '${proof}')
  }, true)
`
}

export function PersonalPluginFrame(props: PluginProps) {
  const { html, bytes, name, mime } = props
  const proof = useMemo(() => crypto.getRandomValues(new Uint32Array(4)).join('-'), [html, bytes, name, mime])
  return <PluginSession key={proof} {...props} proof={proof} />
}

function PluginSession({ html, bytes, name, mime, title, proof }: PluginProps & { proof: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const srcDoc = useMemo(() => isolatedHtmlDocument(html, pluginBridge(proof)), [html, proof])

  useLayoutEffect(() => {
    const element = frame.current!
    let port: MessagePort | undefined
    let active = true, sent = false
    const timeout = window.setTimeout(fail, 10_000)

    function close() {
      if (!active) return
      active = false
      window.clearTimeout(timeout)
      port?.close()
    }
    function fail() {
      if (!active) return
      close()
      setFailed(true)
    }
    function receive({ data }: MessageEvent<unknown>) {
      if (!active || !element.isConnected || !port) return
      if (data === 'error') return fail()
      if (sent) {
        if (data === 'delivered') window.clearTimeout(timeout)
        return
      }
      if (data !== proof) return fail()
      sent = true
      try {
        // Copy exactly this view. Its backing buffer may contain other files
        // and is still owned by the caller.
        const buffer = new Uint8Array(bytes).buffer
        port.postMessage({ type: 'forkself.preview', name, mime, bytes: buffer }, [buffer])
      } catch {
        fail()
      }
    }
    function connect() {
      try {
        const wrapper = element.contentWindow
        if (wrapper?.length !== 1) return fail()
        const channel = new MessageChannel()
        port = channel.port1
        port.onmessage = receive
        port.onmessageerror = fail
        // The opaque origin requires "*". Send only an empty channel until
        // the original inner document identifies itself on that channel.
        wrapper[0].postMessage('forkself.connect', '*', [channel.port2])
      } catch {
        fail()
      }
    }

    // WebKit may fire load before Strict Mode replays the mount effects.
    // Connect on the resulting update so the first cleanup cannot lose the port.
    if (loaded) connect()
    return close
  }, [loaded, bytes, name, mime, proof])

  if (failed) return <div className="attachment-preview-state" role="alert">插件预览失败，请检查插件或切换预览方式。</div>
  return <iframe ref={frame} title={title} sandbox="allow-scripts" allow={previewPermissions}
    referrerPolicy="no-referrer" srcDoc={srcDoc} onLoad={() => setLoaded(true)}
    style={{ display: 'block', width: '100%', height: '100%', border: 0, background: 'white' }} />
}
