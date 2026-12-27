// The wrapper owns frame-src. A policy inside the untrusted document alone
// cannot prevent it from navigating its own frame to another site.
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
  "connect-src 'none'", "worker-src 'none'", "object-src 'none'", "webrtc 'block'",
  "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data: blob:', 'media-src data: blob:', 'font-src data:',
].join('; ')

export const previewPermissions = [
  'accelerometer', 'autoplay', 'camera', 'clipboard-read', 'clipboard-write', 'display-capture',
  'encrypted-media', 'fullscreen', 'gamepad', 'geolocation', 'gyroscope', 'hid', 'magnetometer',
  'microphone', 'midi', 'payment', 'picture-in-picture', 'publickey-credentials-get',
  'screen-wake-lock', 'serial', 'usb', 'xr-spatial-tracking',
].map(feature => feature + " 'none'").join('; ')

// Runs only in the innermost opaque-origin document, before the file's scripts.
// Some browsers ignore the WebRTC CSP directive. Limit that API here too,
// and discard nested frames (srcdoc can create another realm despite frame-src).
const bootstrap = `<script>
(() => {
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCIceTransport']) {
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false })
  }
  const findFrames = document.querySelectorAll.bind(document, 'iframe, frame')
  const remove = Function.prototype.call.bind(Element.prototype.remove)
  new MutationObserver(() => {
    if (window.length) for (const frame of findFrames()) remove(frame)
  }).observe(document, { childList: true, subtree: true })

  // Keep links from replacing a working preview with the browser's CSP error page.
  function preventNavigation(event) {
    const link = event.target.closest?.('a[href], area[href]')
    if (link && !link.getAttribute('href').trim().startsWith('#')) event.preventDefault()
  }
  addEventListener('click', preventNavigation, true)
  addEventListener('auxclick', preventNavigation, true)
`

const annotations = `
  let port, hasSelection = false
  function clearSelection() {
    if (hasSelection) port.postMessage({ type: 'clear' })
    hasSelection = false
  }
  function reportScroll() {
    port?.postMessage({ type: 'scroll', x: scrollX, y: scrollY })
  }
  function reportSelection(event) {
    if (!port || !event.isTrusted) return
    const selection = getSelection()
    if (!selection || selection.isCollapsed || event.target.closest?.('input, textarea, [contenteditable]')) {
      clearSelection()
      return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    const text = Array.from(selection.toString().trim().slice(0, 1002)).slice(0, 501).join('')
    if (!text || !rect.height || rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) {
      clearSelection()
      return
    }
    hasSelection = true
    port.postMessage({ type: 'selection', text, x: rect.left + rect.width / 2, y: rect.top })
  }
  addEventListener('message', event => {
    if (port || !event.isTrusted || event.source !== parent.parent || event.data !== 'preview' || !event.ports[0]) return
    event.stopImmediatePropagation()
    port = event.ports[0]
    port.onmessage = ({ data }) => {
      const options = { left: data.x, top: data.y, behavior: 'instant' }
      if (data.relative) scrollBy(options)
      else scrollTo(options)
      reportScroll()
    }
    reportScroll()
  }, true)
  addEventListener('scroll', reportScroll)
  addEventListener('scroll', clearSelection, true)
  addEventListener('resize', clearSelection)
  addEventListener('pointerup', reportSelection, true)
  addEventListener('keyup', reportSelection, true)
`

const endBootstrap = `
})()
</script>`

export function isolatedHtmlDocument(source: string, bridge = annotations) {
  const content = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="x-dns-prefetch-control" content="off">' + bootstrap + bridge + endBootstrap + source
  const escaped = content.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
  // srcdoc otherwise inherits the dashboard URL as its base, including share tokens.
  return `<!doctype html><meta charset="utf-8"><base href="about:srcdoc">
    <meta name="referrer" content="no-referrer">
    <meta http-equiv="Content-Security-Policy" content="${policy}">
    <style>html,body,iframe{display:block;margin:0;border:0;width:100%;height:100%}</style>
    <iframe title="HTML 内容" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe>`
}
