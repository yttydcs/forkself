import { useEffect, useRef, useState } from 'react'
import {
  AnnotationMode, getDocument, GlobalWorkerOptions,
  type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type RenderTask,
} from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url'
import { maxPdfBytes, readPreviewBytes } from './attachment-preview'
import { ReviewPage, useDocumentReview } from './document-review'

GlobalWorkerOptions.workerSrc = workerUrl

const maxPixels = 4_000_000
const maxEdge = 4096

function PdfPage({ pdf, number }: { pdf: PDFDocumentProxy; number: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    const canvas = ref.current!
    let active = true
    let page: PDFPageProxy | undefined
    let render: RenderTask | undefined
    async function paint() {
      page = await pdf.getPage(number)
      if (!active) return
      const { width, height } = page.getViewport({ scale: 1 })
      const scale = Math.min(2, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
      if (!(width > 0 && height > 0 && scale > 0)) throw new Error('PDF 页面尺寸无效')
      const viewport = page.getViewport({ scale })
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      render = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE })
      await render.promise
    }
    paint().then(
      () => { if (active) setState('ready') },
      () => { if (active) setState('failed') },
    )
    return () => {
      active = false
      render?.cancel()
      page?.cleanup()
    }
  }, [pdf, number])

  return (
    <div className="attachment-pdf-page">
      {state === 'loading' && <span role="status" className="attachment-preview-state">正在绘制页面…</span>}
      {state === 'failed' && <span role="alert" className="attachment-preview-state is-error">无法显示此页，请尝试下载。</span>}
      <ReviewPage kind="pdf" page={number} disabled={state !== 'ready'}>
        <canvas hidden={state !== 'ready'} ref={ref} role="img" aria-label={'PDF 第 ' + number + ' 页'} />
      </ReviewPage>
    </div>
  )
}

export default function AttachmentPdfPreview({ url }: { url: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>()
  const [number, setNumber] = useState(1)
  const focus = useDocumentReview()?.focus
  useEffect(() => {
    const doc = focus?.region.document
    if (doc?.kind === 'pdf' && pdf && doc.page <= pdf.numPages) setNumber(doc.page)
  }, [pdf, focus])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let task: PDFDocumentLoadingTask | undefined
    async function load() {
      const data = await readPreviewBytes(url, signal, maxPdfBytes, 'application/pdf')
      if (signal.aborted) return
      // The display API gets only bytes. No viewer, script manager, links,
      // annotation layer, form UI or document-supplied resource URLs.
      task = getDocument({
        data, enableXfa: false, useWorkerFetch: false, useWasm: false,
        maxImageSize: 16_000_000, canvasMaxAreaInBytes: maxPixels * 4,
      })
      const document = await task.promise
      if (!signal.aborted) setPdf(document)
    }
    load().catch(() => { if (!signal.aborted) setPdf(null) })
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [url])

  if (pdf === null) return <div role="alert" className="attachment-preview-state is-error">无法预览此 PDF，请尝试下载。</div>
  if (!pdf) return <div role="status" className="attachment-preview-state">正在加载 PDF…</div>
  return (
    <div className="attachment-pdf">
      <div className="attachment-pdf-controls">
        <button type="button" className="button button-quiet button-sm" disabled={number === 1} onClick={() => setNumber(number - 1)}>上一页</button>
        <span className="attachment-preview-meta" aria-live="polite">{number} / {pdf.numPages}</span>
        <button type="button" className="button button-quiet button-sm" disabled={number === pdf.numPages} onClick={() => setNumber(number + 1)}>下一页</button>
      </div>
      <PdfPage key={number} pdf={pdf} number={number} />
    </div>
  )
}
