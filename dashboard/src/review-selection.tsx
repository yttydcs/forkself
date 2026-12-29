import { type RefObject, useEffect, useRef, useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { useReviewCallout, type Bounds } from './review-callout'
import type { PreviewSelection } from './web-preview'

type Excerpt = { text: string; bounds: Bounds; sequence?: number }

function replySequence(range: Range) {
  const markdown = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest('.message-markdown')
  const start = markdown(range.startContainer)
  if (!start || start !== markdown(range.endContainer)) return
  const sequence = Number(start.parentElement?.dataset.replySequence)
  if (Number.isSafeInteger(sequence) && sequence > 0) return sequence
}

function pageExcerpt(selection: PreviewSelection | null): Excerpt | undefined {
  if (!selection) return
  const { x, y, text } = selection
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || !Number.isFinite(x) || !Number.isFinite(y)) return
  return { text: text.trim(), bounds: { top: y, bottom: y, left: x, right: x } }
}

export function ReviewSelection({ web, clearWeb, annotate, replyStage }: {
  replyStage?: RefObject<HTMLElement | null>
  web?: PreviewSelection | null
  clearWeb: () => void
  annotate: (text: string, bounds: Bounds, sequence?: number) => void
}) {
  const bubble = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<Excerpt>()
  const excerpt = web !== undefined ? pageExcerpt(web) : selection
  const tooLong = excerpt && (excerpt.text.length > 1000 || Array.from(excerpt.text).length > 500)
  useReviewCallout(bubble, !!excerpt, undefined, excerpt?.bounds, replyStage)

  useEffect(() => {
    if (web !== undefined) return
    const stage = replyStage?.current ?? bubble.current?.closest('.review-host')?.querySelector('.attachment-preview-stage')
    if (!stage) return
    function update() {
      const selected = window.getSelection()
      if (!selected?.rangeCount || selected.isCollapsed || !stage?.contains(selected.anchorNode) ||
        !stage.contains(selected.focusNode)) {
        setSelection(undefined)
        return
      }
      const range = selected.getRangeAt(0)
      const sequence = replyStage ? replySequence(range) : undefined
      if (replyStage && !sequence) {
        setSelection(undefined)
        return
      }
      const bounds = range.getBoundingClientRect?.()
      if (!bounds) return
      const box = stage.getBoundingClientRect()
      if (bounds.bottom < box.top || bounds.top > box.bottom || bounds.left > box.right || bounds.right < box.left) {
        setSelection(undefined)
        return
      }
      const text = selected.toString().trim()
      setSelection(text ? { text, bounds, sequence } : undefined)
    }
    document.addEventListener('selectionchange', update)
    stage.addEventListener('scroll', update, true)
    return () => {
      document.removeEventListener('selectionchange', update)
      stage.removeEventListener('scroll', update, true)
    }
  }, [web, replyStage])

  function clear() {
    if (web !== undefined) clearWeb()
    else window.getSelection()?.removeAllRanges()
    setSelection(undefined)
  }

  return <div ref={bubble} className="review-selection" hidden={!excerpt}>
    {tooLong ? <span role="status">请将选中的原文缩短到 500 字以内。</span> :
      <button type="button" onPointerDown={e => e.preventDefault()}
        onClick={() => {
          if (!excerpt) return
          clear()
          if (replyStage) annotate(excerpt.text, excerpt.bounds, excerpt.sequence)
          else annotate(excerpt.text, excerpt.bounds)
        }}>
        <MessageSquarePlus size={15} aria-hidden />标注
      </button>}
  </div>
}
