import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { PlatformApi } from './api'
import { useReviewSnapshot } from './review-snapshot'
import { stableElements, tabCapture } from './web-capture'
import { elementLabel, formatReviewMessage } from './review-citation'

const region = {
  x: 0.25, y: 0.1, width: 0.3, height: 0.2,
  element: { tag: 'button', label: '确认订单', color: '#112233', fontSize: '14px', id: 'confirm', className: 'btn primary' },
}
const frame = { width: 600, height: 400, scrollX: 0, scrollY: 10, elements: [region] }

describe('static tab capture', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(['timeout', 'unmount'])('releases a stalled cropped stream on %s', async reason => {
    vi.useFakeTimers()
    const track = {
      getSettings: () => ({ displaySurface: 'browser' }),
      applyConstraints: vi.fn(), cropTo: vi.fn(), stop: vi.fn(),
    }
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] }
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(stream) } })
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockReturnValue(new Promise(() => {}))
    const draw = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    const target = { api: new PlatformApi(), sessionId: 's1', onReady: vi.fn() }
    const { result, unmount } = renderHook(() => useReviewSnapshot(target))
    const surface = document.body.appendChild(document.createElement('div'))
    try {
      const fromElement = vi.fn().mockResolvedValue({ region: true })
      const capture = tabCapture(surface, { fromElement })
      let pending!: Promise<unknown>
      await act(async () => { pending = result.current.prepare(capture) })
      expect(track.applyConstraints).toHaveBeenCalledWith({ frameRate: { min: 1 } })
      expect(track.applyConstraints).toHaveBeenCalledBefore(track.cropTo)
      expect(fromElement).toHaveBeenCalledWith(surface)
      expect(track.cropTo).toHaveBeenCalledBefore(play)
      expect(play.mock.contexts[0]).toMatchObject({ muted: true, playsInline: true, srcObject: stream })
      if (reason === 'unmount') unmount()
      else await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
      await pending
      if (reason === 'timeout') expect(result.current.error).toContain('未收到画面')
      expect(track.stop).toHaveBeenCalledOnce()
      expect(play.mock.contexts[0]).toMatchObject({ srcObject: null })
      expect(draw).not.toHaveBeenCalled()
    } finally {
      surface.remove()
    }
  })
})

describe('HTML screenshot annotations', () => {
  it('accepts a consistently scaled capture and rejects stale or cropped geometry', () => {
    const canvas = { width: 1200, height: 800 }
    expect(stableElements(frame, structuredClone(frame), canvas)).toEqual([region])
    expect(stableElements(frame, frame, { width: 800, height: 1200 })).toEqual([])
    expect(stableElements(frame, null, canvas)).toEqual([])
    for (const patch of [
      { scrollY: 12 }, { height: 480 }, { elements: [] }, { elements: [{ ...region, x: 0.45 }] },
      { elements: [{ ...region, element: { ...region.element, label: '取消订单' } }] },
    ]) expect(stableElements(frame, { ...frame, ...patch }, canvas)).toEqual([])
  })

  it('shows a short label and keeps element details with the manually quoted screenshot', () => {
    expect(elementLabel(region.element)).toBe('按钮「确认订单」')
    const note = { id: 'n1', text: '放到右侧', author: '用户', region, resolved: false, createdAt: '2026-05-11T09:00:00Z' }
    const text = formatReviewMessage('', [{ file: { assetId: 'a1', name: '截图.png' }, note, number: 1 }])
    for (const part of ['截图.png', 'button#confirm.btn.primary', '确认订单', '#112233', '14px', '25.0%', '> 放到右侧']) {
      expect(text).toContain(part)
    }
  })
})
