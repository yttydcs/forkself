import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, House, Maximize, Minus, Plus, RotateCw } from 'lucide-react'
import { Button } from './ui'
import './preview-navigator.css'

type Props = {
  label: string
  percent: string
  overview: ReactNode
  compact: boolean
  min: boolean
  max: boolean
  original: boolean
  onOriginal: () => void
  onZoom: (direction: 1 | -1) => void
  onReset: () => void
  fit?: { active: boolean; apply: () => void }
  onRotate?: () => void
}

export function PreviewNavigator({ label, percent, overview, compact, min, max, original,
  onOriginal, onZoom, onReset, fit, onRotate }: Props) {
  const [expanded, setExpanded] = useState<boolean>()
  const visible = expanded ?? !compact
  const toggle = visible ? '收起小地图' : '展开小地图'
  return <div className="preview-navigator" role="group" aria-label={label}>
    {visible && overview && <div className="preview-map">{overview}</div>}
    <div className="image-viewer-tools">
      <Button variant="quiet" className="icon-button" aria-label="缩小" title="缩小 (−)"
        disabled={min} onClick={() => onZoom(-1)}><Minus size={15} /></Button>
      <Button variant="quiet" className="image-viewer-percent" title="原始大小 (1:1)" aria-label="原始大小"
        aria-pressed={original} aria-description={'当前缩放 ' + percent} onClick={onOriginal}>
        {percent}
      </Button>
      <Button variant="quiet" className="icon-button" aria-label="放大" title="放大 (+)"
        disabled={max} onClick={() => onZoom(1)}><Plus size={15} /></Button>
      <span className="image-viewer-divider" aria-hidden />
      {fit && <Button variant="quiet" className="icon-button" aria-label="适应窗口" title="适应窗口 (0)"
        aria-pressed={fit.active} onClick={fit.apply}><Maximize size={14} /></Button>}
      {onRotate && <Button variant="quiet" className="icon-button" aria-label="顺时针旋转" title="顺时针旋转 (R)"
        onClick={onRotate}><RotateCw size={15} /></Button>}
      <Button variant="quiet" className="icon-button" aria-label="重置视图" title="重置视图"
        onClick={onReset}><House size={15} /></Button>
      {overview && <Button variant="quiet" className="icon-button" aria-label={toggle} title={toggle}
        aria-expanded={visible} onClick={() => setExpanded(!visible)}>
        {visible ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </Button>}
    </div>
  </div>
}
