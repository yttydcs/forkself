import { type RefObject, useEffect, useRef, useState } from 'react'
import { CornerDownLeft, MessageSquarePlus } from 'lucide-react'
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

export function ReviewSelection({ web, clearWeb, annotate, quote, replyStage }: {
  replyStage?: RefObject<HTMLElement | null>
  web?: PreviewSelection | null
  clearWeb: () => void
  annotate: (text: string, bounds: Bounds, sequence?: number) => void
  quote?: (text: string, sequence?: number) => void
}) {
  const bubble = useRef<HTMLDivElement>(null)
  const pointerSelecting = useRef(false)
  const [selection, setSelection] = useState<Excerpt>()
  const excerpt = web !== undefined ? pageExcerpt(web) : selection
  const tooLong = excerpt && (excerpt.text.length > 1000 || Array.from(excerpt.text).length > 500)
  useReviewCallout(bubble, !!excerpt, undefined, excerpt?.bounds, replyStage)

  useEffect(() => {
    if (web !== undefined) return
    const stage = replyStage?.current ?? bubble.current?.closest('.review-host')?.querySelector('.attachment-preview-stage')
    if (!stage) return
    let rafId = 0
    function readSelection() {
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
    function handleSelectionChange() {
      if (pointerSelecting.current) return
      readSelection()
    }
    function handlePointerDown(event: PointerEvent) {
      if (event.button !== 0) return
      if (event.target instanceof Node && bubble.current?.contains(event.target)) return
      pointerSelecting.current = true
      setSelection(undefined)
    }
    function finishPointerSelection() {
      if (!pointerSelecting.current) return
      pointerSelecting.current = false
      readSelection()
      window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        if (!pointerSelecting.current) readSelection()
      })
    }
    stage.addEventListener('pointerdown', handlePointerDown as EventListener, true)
    window.addEventListener('pointerup', finishPointerSelection, true)
    window.addEventListener('pointercancel', finishPointerSelection, true)
    window.addEventListener('blur', finishPointerSelection)
    document.addEventListener('selectionchange', handleSelectionChange)
    stage.addEventListener('scroll', handleSelectionChange, true)
    return () => {
      window.cancelAnimationFrame(rafId)
      pointerSelecting.current = false
      stage.removeEventListener('pointerdown', handlePointerDown as EventListener, true)
      window.removeEventListener('pointerup', finishPointerSelection, true)
      window.removeEventListener('pointercancel', finishPointerSelection, true)
      window.removeEventListener('blur', finishPointerSelection)
      document.removeEventListener('selectionchange', handleSelectionChange)
      stage.removeEventListener('scroll', handleSelectionChange, true)
    }
  }, [web, replyStage])

  function clear() {
    if (web !== undefined) clearWeb()
    else window.getSelection()?.removeAllRanges()
    setSelection(undefined)
  }

  return <div ref={bubble} className="review-selection" hidden={!excerpt}>
    {tooLong ? <span role="status">请将选中的原文缩短到 500 字以内。</span> : <>
      {quote && <button type="button" onPointerDown={e => e.preventDefault()}
        onClick={() => {
          if (!excerpt) return
          const { text, sequence } = excerpt
          clear()
          quote(text, sequence)
        }}>
        <CornerDownLeft size={15} aria-hidden />引用
      </button>}
      <button type="button" onPointerDown={e => e.preventDefault()}
        onClick={() => {
          if (!excerpt) return
          const { text, bounds, sequence } = excerpt
          clear()
          if (replyStage) annotate(text, bounds, sequence)
          else annotate(text, bounds)
        }}>
        <MessageSquarePlus size={15} aria-hidden />标注
      </button>
    </>}
  </div>
}
