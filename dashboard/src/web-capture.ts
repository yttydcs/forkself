import type { HtmlElementSnapshot } from './html-elements'

// Region Capture is optional and not yet included in lib.dom.
type RegionCapture = { fromElement: (element: Element) => Promise<unknown> }
type TabTrack = MediaStreamTrack & { cropTo?: (target: unknown) => Promise<void> }

export function regionCapture() {
  const crop = (window as Window & { CropTarget?: RegionCapture }).CropTarget
  return typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof crop?.fromElement === 'function' ? crop : undefined
}

export function tabCapture(surface?: HTMLElement, crop = regionCapture()) {
  return {
    options: {
      video: { displaySurface: 'browser' }, audio: false, monitorTypeSurfaces: 'exclude',
      surfaceSwitching: 'exclude', preferCurrentTab: !!surface, selfBrowserSurface: surface ? 'include' : 'exclude',
    },
    async prepare(track: TabTrack) {
      // Picker settings are hints. Never use a monitor, a window or an unidentified surface.
      if (track?.getSettings?.().displaySurface !== 'browser') {
        throw new Error('请选择浏览器标签页。无法识别标签页时，请改用截图。')
      }
      if (!surface) return
      if (!crop || !track.cropTo) throw new Error('浏览器不支持截取网页区域，请改选外部标签页或使用截图。')
      // Static tabs may stop emitting frames before the cropped video starts.
      // Set the minimum refresh rate before cropping so the crop is the final operation.
      await track.applyConstraints?.({ frameRate: { min: 1 } })
      try {
        const region = await crop.fromElement(surface)
        if (!region || !surface.isConnected) throw new Error('网页区域不可用。')
        await track.cropTo(region)
      } catch {
        throw new Error('无法截取网页区域。请选择当前工作台标签页，或改选外部标签页。')
      }
    },
  }
}

// The DOM is an optional hint. A different viewport, scroll offset, layout or visible
// label across the captured frame invalidates the entire index, never the pixels.
export function stableElements(before: HtmlElementSnapshot | null, after: HtmlElementSnapshot | null,
  canvas: { width: number; height: number }) {
  if (!before || !after || before.width <= 0 || before.height <= 0 ||
    before.width !== after.width || before.height !== after.height ||
    before.scrollX !== after.scrollX || before.scrollY !== after.scrollY ||
    Math.abs(canvas.width * before.height - canvas.height * before.width) > 2 * Math.max(before.width, before.height) ||
    JSON.stringify(before.elements) !== JSON.stringify(after.elements)) return []
  return before.elements
}
