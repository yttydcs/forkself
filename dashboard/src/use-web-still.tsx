import { useContext, useLayoutEffect, useState } from 'react'
import { DraftSlotContext } from './preview-drafts'
import { ArrowLeft, Crop, Trash2 } from 'lucide-react'
import type { ReviewRegion } from './attachment-review-contract'
import { ImageViewer } from './image-viewer'
import { useReviewSnapshot, type ReviewSnapshotTarget } from './review-snapshot'
import type { MessageAttachment } from './types'
import { Button } from './ui'
import { elementLabel, reviewLocation } from './review-citation'
import './live-web-preview.css'

export type SaveWebStill = (file: MessageAttachment, region?: ReviewRegion, elements?: readonly ReviewRegion[]) => void

export function useWebStill(target: ReviewSnapshotTarget, onCapture?: SaveWebStill) {
  const slot = useContext(DraftSlotContext)
  const { api, sessionId, projectId } = target
  const initial = slot?.drafts.get(slot.key)
  const saved = initial && initial.identity === api.identityKey && initial.sessionId === sessionId && initial.projectId === projectId
    ? initial : undefined
  const [view, setView] = useState<'web' | 'loading' | 'still'>(saved?.visible ? 'loading' : 'web')
  const [region, setRegion] = useState<ReviewRegion | undefined>(saved?.region)

  function ready(file: MessageAttachment) {
    if (onCapture && preview?.elements?.length) onCapture(file, region, preview.elements)
    else if (onCapture) onCapture(file, region)
    else target.onReady(file)
    setRegion(undefined)
    setView('web')
  }

  const { busy, error, preview, prepare, reset, upload, crop, identity, dismissError } = useReviewSnapshot(
    { ...target, onReady: ready }, slot ? { image: saved?.image } : undefined)
  useLayoutEffect(() => {
    if (!slot) return
    const old = slot.drafts.get(slot.key)
    if (old && old.image !== preview) URL.revokeObjectURL(old.image.url)
    if (preview) {
      slot.drafts.set(slot.key, { image: preview, region, visible: view !== 'web', identity, sessionId, projectId })
    } else slot.drafts.delete(slot.key)
  }, [slot, identity, sessionId, projectId, preview, region, view])
  const draft = view !== 'web' ? preview : undefined
  const heading = draft && '画面已定格 · ' + draft.capturedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  async function capture(input: Parameters<typeof prepare>[0]) {
    if (await prepare(input)) {
      setRegion(undefined)
      setView('loading')
    }
  }

  const tools = draft && <>
    <Button size="sm" variant="quiet" autoFocus disabled={!!busy} onClick={() => setView('web')}>
      <ArrowLeft size={14} aria-hidden />返回网页
    </Button>
    <Button size="sm" variant="primary" disabled={view !== 'still' || !!busy} onClick={() => void upload()}>
      {busy === 'uploading' ? '保存中…' : '保存并标注'}
    </Button>
  </>

  const hint = region?.element ? '已选中' + elementLabel(region.element)
    : region ? '已选中区域。'
    : draft?.elements?.length ? '单击选中元素，拖动框选，按住 Alt 单击标点。'
    : draft?.elements ? '未匹配到稳定元素，可单击标点或拖动框选。'
    : '单击标记位置或拖动框选。'

  const body = draft && <div className="live-web-draft" onLoadCapture={event => {
    if (event.target instanceof HTMLImageElement && event.target.src === draft.url) setView('still')
  }}>
    <ImageViewer compactTools src={draft.url} alt="待保存的静态画面" review={onCapture ? {
      placing: view === 'still' && !busy, elements: draft.elements,
      pins: region ? [{ ...region, id: 'pending', number: 1, label: '取消选区' }] : [],
      selectedId: region ? 'pending' : undefined,
      onPlace: setRegion, onSelect: () => { if (!busy) setRegion(undefined) },
    } : undefined} onError={() => reset('无法显示画面，请重新截图。')} />
    <div className="live-web-bar">
      <span>{onCapture && <span className="web-still-hint" title={region?.element ? reviewLocation(region) : hint}>{hint}</span>}
        {target.projectId ? '保存后项目成员可见。' : '保存到你的个人资源。'}请先检查敏感信息。</span>
      {region && region.width > 0 && region.height > 0 && <Button size="sm" variant="quiet"
        title="仅保留框内的画面，之后可重新标注" disabled={!!busy || view !== 'still'} onClick={async () => {
          if (await crop(region)) {
            setRegion(undefined)
            setView('loading')
          }
        }}><Crop size={14} aria-hidden />裁剪到选区</Button>}
      <Button size="sm" variant="quiet" disabled={!!busy} onClick={() => { setRegion(undefined); reset() }}>
        <Trash2 size={14} aria-hidden />丢弃
      </Button>
    </div>
  </div>

  return { heading, tools, body, busy, error, capture, reset, dismissError, hasDraft: !!preview, resume: () => setView('loading') }
}
