import { maxPreviewElements, previewElementTags } from './html-elements'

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

// Only the built-in HTML viewer installs this part of the bridge. No pointer
// positions cross the boundary, and only a bounded index of visible boxes
// is built on explicit request. Skip ambiguous targets rather than guessing.
const elementIndex = String.raw`
  const tags = new Set('${previewElementTags}'.split(','))
  const controls = 'button,a,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"]'
  const excluded = 'input,textarea,select,option,output,[contenteditable],[role="textbox"],[hidden],[aria-hidden="true"],[inert]'
  const identifier = /^[a-zA-Z_][a-zA-Z0-9_-]{0,47}$/
  function visible(node, rect) {
    if (rect.width < 2 || rect.height < 2 || rect.left < 0 || rect.top < 0 ||
        rect.right > innerWidth || rect.bottom > innerHeight) return false
    if (!node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return false
    const x = Math.min(4, rect.width / 4), y = Math.min(4, rect.height / 4)
    for (const [px, py] of [[rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + x, rect.top + y], [rect.right - x, rect.top + y],
      [rect.left + x, rect.bottom - y], [rect.right - x, rect.bottom - y]]) {
      if (!node.contains(document.elementFromPoint(px, py))) return false
    }
    return true
  }
  function labelFor(node) {
    // Never copy a subtree or read form values. A button may wrap one short, visible span.
    const leaf = node.childNodes.length === 1 && node.firstElementChild?.localName === 'span' ? node.firstElementChild : node
    const text = leaf.firstChild
    if (!text || text.nodeType !== 3 || leaf.childNodes.length !== 1 || text.length > 160 ||
        leaf.matches(excluded) || leaf.scrollWidth > leaf.clientWidth && leaf.clientWidth) return
    const style = getComputedStyle(leaf)
    if (style.webkitTextSecurity && style.webkitTextSecurity !== 'none' ||
        style.color.startsWith('rgba') || style.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return
    const range = document.createRange()
    range.selectNodeContents(text)
    if (range.getClientRects().length !== 1 || !visible(leaf, range.getBoundingClientRect())) return
    const label = text.data.replace(/\s+/g, ' ').trim()
    if (label && Array.from(label).length <= 80 && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(label)) return label
  }
  function describe(node) {
    const style = getComputedStyle(node)
    const result = { tag: node.localName }
    const label = labelFor(node)
    if (label) result.label = label
    if (identifier.test(node.id)) result.id = node.id
    if (node.className.length <= 256) {
      const names = node.className.split(/\s+/).filter(name => identifier.test(name)).slice(0, 3)
      if (names.length) result.className = names.join(' ')
    }
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(style.color)
    if (rgb) result.color = '#' + rgb.slice(1).map(n => Number(n).toString(16).padStart(2,'0')).join('')
    const size = parseFloat(style.fontSize)
    if (size >= 1 && size <= 255) result.fontSize = Number(size.toFixed(2)) + 'px'
    return result
  }
  function readElements() {
    const width = innerWidth, height = innerHeight
    const elements = []
    const nodes = document.getElementsByTagName('*')
    let checked = 0
    for (let i = 0; i < 4096 && elements.length < ${maxPreviewElements}; i++) {
      const node = nodes[i]
      if (!node) break
      if (!(node instanceof HTMLElement) || !tags.has(node.localName)) continue
      const control = node.matches(controls)
      if (!control && (node.childNodes.length !== 1 || node.firstChild?.nodeType !== 3)) continue
      if (node.closest(excluded) || node.parentElement?.closest(controls)) continue
      const rect = node.getBoundingClientRect()
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= height || rect.left >= width) continue
      if (++checked > 384) break
      if (node.getClientRects().length !== 1 || !visible(node, rect)) continue
      const element = describe(node)
      if (!control && !element.label) continue
      const x = rect.left / width, y = rect.top / height
      elements.push({ x, y, width: Math.min(1 - x, rect.width / width),
        height: Math.min(1 - y, rect.height / height), element })
    }
    return { width, height, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY), elements }
  }
`

const annotations = elementIndex + `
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
      if (data.type === 'elements') {
        try {
          port.postMessage({ type: 'elements', id: data.id, snapshot: readElements() })
        } catch {
          port.postMessage({ type: 'elements', id: data.id, snapshot: null })
        }
        return
      }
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
