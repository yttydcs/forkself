import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { RefreshCw } from 'lucide-react'
import { ApiError, PlatformApi, newReviewGuest } from './api'
import type { ReviewData, ReviewNote, ReviewOwner, ReviewRegion, ReviewTarget } from './attachment-review-contract'
import { isOfficeKind } from './attachment-preview'
import { defaultPreviewViewId } from './preview-views'
import { PreviewCaptureContext } from './preview-capture-context'
import { DocumentReview } from './document-review'
import { AttachmentViewer, deliveredPreview, usePreviewView, type AttachmentPreviewProps } from './conversation-attachments'
import type { ReviewCitation } from './review-citation'
import { ReviewInvites } from './review-invites'
import { ReviewNotes, type NoteView } from './review-notes'
import type { PreviewSelection } from './web-preview'
import { ReviewSnapshotButton } from './review-snapshot'
import type { MessageAttachment } from './types'
import { Button, Notice } from './ui'
import { ShareButton } from './share-button'
import { useAttachmentReview } from './use-attachment-review'
import { errorMessage } from './use-platform'
import './attachment-review.css'

export type ReviewActions = {
  readOnly?: boolean
  initialAnnotation?: { region?: ReviewRegion; elements?: readonly ReviewRegion[] }
  projectId?: string
  onDraft?: (entries: ReviewCitation[]) => void
  onNotesChange?: (assetId: string, notes: readonly ReviewNote[]) => void
  onSnapshot?: (file: MessageAttachment) => void
}

type OwnerPreview = AttachmentPreviewProps & ReviewActions & {
  api: PlatformApi
  target: ReviewOwner
  snapshot?: ReviewData
  includeOriginal?: boolean
}

export function ReviewableAttachment({ api, target, snapshot, includeOriginal, projectId, readOnly, initialAnnotation, onDraft, onNotesChange, onSnapshot, ...preview }: OwnerPreview) {
  const { sessionId, assetId } = target
  const owner = useMemo(() => ({ sessionId, assetId }), [sessionId, assetId])
  const [sharing, setSharing] = useState(false)
  const review = useAttachmentReview(api, owner, snapshot)
  const notify = useRef(onNotesChange)
  useLayoutEffect(() => { notify.current = onNotesChange }, [onNotesChange])
  useLayoutEffect(() => {
    const { data } = review
    if (data && data !== snapshot && data.file.assetId === assetId) notify.current?.(assetId, data.notes)
  }, [assetId, review.data, snapshot])
  const closeShare = () => setSharing(false)
  const actions = <div className="conversation-actions">
    {!readOnly && deliveredPreview(preview.attachment) && <ShareButton subject="预览" shared={!!review.data?.invites.length} onClick={() => setSharing(true)} />}
    {preview.actions}
  </div>
  return <>
    <Surface api={api} target={owner} readOnly={readOnly} review={review} preview={{ ...preview, actions }}
      projectId={projectId} initialAnnotation={initialAnnotation} onSnapshot={onSnapshot}
      onDraft={(includeOriginal ?? Boolean(snapshot)) && onDraft ? entries => onDraft(entries.map(entry => entry.file
        ? { ...entry, includeOriginal: true } : entry)) : onDraft} />
    {!readOnly && sharing && <ReviewInvites api={api} target={owner} projectId={projectId} invites={review.data?.invites ?? []}
      loading={!review.data} error={review.error} refresh={review.refresh} close={closeShare} />}
  </>
}

export function SharedReviewPage({ initialApi, token }: { initialApi?: PlatformApi; token: string }) {
  const [api] = useState(() => initialApi ?? new PlatformApi())
  const [target] = useState(() => newReviewGuest(token))
  if (token.startsWith('arptok_')) return <ProjectReview api={api} target={target} />
  return <GuestPreview api={api} target={target} />
}

type GuestProps = { api: PlatformApi; target: ReturnType<typeof newReviewGuest> }

function ProjectReview({ api, target }: GuestProps) {
  const boundary = useSyncExternalStore(api.subscribeAccountBoundary, () => api.accountBoundary)
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const [check, setCheck] = useState(0)
  const [verified, setVerified] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const request = new AbortController()
    api.me(request.signal).then(() => {
      if (!request.signal.aborted) setVerified(api.identityKey)
    }, err => {
      if (!request.signal.aborted) setError(err instanceof ApiError && err.status === 401
        ? '请先登录受邀的项目账号，再回到这里打开文件。' : errorMessage(err))
    })
    return () => request.abort()
  }, [api, check])
  if (verified === identity && boundary.status === 'ready' && api.currentUser) {
    return <GuestPreview key={identity} api={api} target={target} />
  }
  const problem = error || (verified && (boundary.message || '登录账号已变更，请重新验证。'))
  return <main className="review-page">
    <div className="review-page-status">
      {problem ? <>
        <Notice>{problem}</Notice>
        <a href={window.location.pathname} target="_blank" rel="noopener noreferrer">登录工作台</a>
        <Button onClick={() => { setVerified(''); setError(''); setCheck(n => n + 1) }}>重新验证</Button>
      </> : <span role="status">正在验证项目账号…</span>}
    </div>
  </main>
}

function GuestPreview({ api, target }: GuestProps) {
  const review = useAttachmentReview(api, target)
  const { data, error, refresh } = review
  const [url, setUrl] = useState('')
  const [fileError, setFileError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const kind = data && deliveredPreview(data.file)
  useEffect(() => {
    if (!kind) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    const mode = kind === 'archive' ? 'archive' : isOfficeKind(kind) ? 'office' : 'preview'
    api.reviewContent(target, controller.signal, mode).then(blob => {
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }).catch(err => {
      if (!controller.signal.aborted) setFileError(errorMessage(err))
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [api, target, kind, attempt])

  const problem = !data ? error : !kind ? '此文件暂不支持在线预览。' : fileError
  return <main className="review-page">
    {data && kind && url && !problem
      ? <Surface api={api} target={target} review={review} preview={{
        attachment: data.file, resolveUrl: () => url, hideDownload: true,
        actions: <span className="review-access">{data.permission === 'comment' ? '可标注' : '仅查看'}</span>,
      }}/>
      : <div className="review-page-status">
        {problem ? <>
          <Notice tone="error">{problem}</Notice>
          <Button onClick={() => { setFileError(''); setUrl(''); refresh(); setAttempt(v => v + 1) }}>重试</Button>
        </> : <span role="status">正在打开分享的文件…</span>}
      </div>}
  </main>
}

type SurfaceProps = ReviewActions & {
  api: PlatformApi
  target: ReviewTarget
  review: ReturnType<typeof useAttachmentReview>
  preview: AttachmentPreviewProps
}

function Surface({ api, target, readOnly, review, preview, onDraft, onSnapshot, projectId, initialAnnotation }: SurfaceProps) {
  const ref = useRef<HTMLDivElement>(null)
  const capture = useContext(PreviewCaptureContext)
  const view = usePreviewView(preview)
  const [marking, setMarking] = useState(!!initialAnnotation)
  const [webSelection, setWebSelection] = useState<PreviewSelection | null>(null)
  const [selection, setSelection] = useState<string>()
  const [focus, setFocus] = useState<{id: string; region: ReviewRegion}>()
  const [noteView, setNoteView] = useState<NoteView>(initialAnnotation?.region ? initialAnnotation : null)
  const composing = useRef(false)
  const { data, error, save, remove, fail, refresh } = review
  const owner = 'sessionId' in target
  const writable = !!data && (owner ? !readOnly : data.permission === 'comment')
  const placing = writable && marking
  const kind = view.preview
  const spatial = kind === 'image' || kind === 'model'
  const office = kind === 'pdf' || isOfficeKind(kind)
  const canLocate = !!view.active?.location
  const region = writable && typeof noteView === 'object' ? noteView?.region : undefined
  const temporaryPin = 'pending-annotation'
  const selectedId = noteView === 'single' ? selection : region ? temporaryPin : undefined

  useLayoutEffect(() => {
    if (!selection || !data || data.notes.some(note => note.id === selection)) return
    setSelection(undefined)
    setFocus(undefined)
    setNoteView(current => current === 'single' ? null : current)
  }, [data, selection])

  function locate(anchor?: ReviewRegion) {
    const doc = anchor?.document
    if (doc?.kind === 'source' || doc?.kind === 'web') view.onViewChange(doc.kind)
    else if (anchor && kind === 'svg') view.onViewChange('graphic')
    else if (anchor && view.active?.id.startsWith('personal:')) {
      const builtin = defaultPreviewViewId(preview.attachment)
      if (builtin) view.onViewChange(builtin)
    }
  }
  function select(id: string) {
    const anchor = data?.notes.find(note => note.id === id)?.region
    locate(anchor)
    setSelection(id)
    setFocus(office && anchor?.document ? { id, region: anchor } : undefined)
    setNoteView('single')
  }
  function toggleMode() {
    if (!writable) return
    const range = window.getSelection()
    if (range?.rangeCount && ref.current?.contains(range.anchorNode)) range.removeAllRanges()
    setWebSelection(null)
    setNoteView(!placing && !canLocate ? {} : null)
    setMarking(!placing)
  }
  const pins = useMemo(() => data?.notes.flatMap((note, i) =>
    note.region ? [{ ...note.region, id: note.id, number: i + 1, label: note.text.slice(0, 100), resolved: note.resolved }] : []) ?? [], [data])
  const snapshotButton = owner && !spatial && !office && onSnapshot && <ReviewSnapshotButton api={api}
    sessionId={target.sessionId} projectId={projectId} web={view.builtin?.capture}
    sourceName={preview.attachment.name} onReady={onSnapshot} />
  const bar = <>
    {!data && !error && <span className="review-access" role="status">正在加载标注…</span>}
    {writable && owner && view.builtin?.capture && capture?.button}
    {data && <ReviewNotes api={api} target={target} data={data} writable={writable} selection={selection} select={select}
      snapshotButton={snapshotButton} view={noteView} setView={setNoteView} locate={locate} selectedId={selectedId}
      active={view.active} webSelection={webSelection} clearWeb={() => setWebSelection(null)}
      placing={placing} toggleMode={toggleMode} canLocate={canLocate}
      save={save} remove={remove} fail={fail} onDraft={onDraft} refresh={refresh} />}
  </>
  const overlay = data ? {
    elements: initialAnnotation?.elements,
    dismissNote: noteView ? () => setNoteView(null) : undefined,
    pins: region ? [...pins, { ...region, number: data.notes.length + 1, id: temporaryPin }] : pins,
    selectedId, placing: placing && canLocate,
    onSelect: (id: string) => {
      if (id === temporaryPin) {
        ref.current?.querySelector<HTMLTextAreaElement>('.review-bar-input')?.focus()
        return
      }
      select(id)
    },
    onPlace: (next: ReviewRegion) => {
      if (placing && canLocate) setNoteView({ region: next })
    },
  } : undefined

  return <div ref={ref} className="review-host"
    onCompositionStartCapture={() => { composing.current = true }}
    onCompositionEndCapture={() => { composing.current = false }}
    onClick={event => {
      if (!placing || canLocate || noteView || !window.getSelection()?.isCollapsed || !(event.target instanceof Element)) return
      if (event.target.closest('.attachment-preview-stage') &&
        !event.target.closest('button, a, input, textarea, audio, video, select, summary, [contenteditable=true]')) setNoteView({})
    }}
    onKeyDownCapture={event => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        !(event.target instanceof Element) || !event.currentTarget.contains(event.target) ||
        event.target.closest('dialog, [role="menu"], [aria-haspopup="listbox"][aria-expanded="true"]')) return
      if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) {
        if (event.key === 'Escape') event.stopPropagation()
        return
      }
      if (event.key.toLowerCase() === 'c' && writable && !event.target.closest('input, textarea, [contenteditable=true]')) {
        event.preventDefault()
        event.stopPropagation()
        toggleMode()
      } else if (event.key === 'Escape' && (placing || noteView || webSelection ||
        ref.current?.querySelector('.review-selection:not([hidden])'))) {
        event.preventDefault()
        event.stopPropagation()
        if (noteView) setNoteView(null)
        else if (webSelection) setWebSelection(null)
        else if (ref.current?.querySelector('.review-selection:not([hidden])')) window.getSelection()?.removeAllRanges()
        else setMarking(false)
        const trigger = noteView === 'list' || !writable ? '.review-bar-toggle' : '.review-bar-mark'
        ref.current?.querySelector<HTMLButtonElement>(trigger)?.focus({ preventScroll: true })
      }
    }}>
    <DocumentReview overlay={office ? overlay : undefined} focus={focus}>
      <AttachmentViewer key={view.previewUrl} {...preview} reviewBar={bar} imageReview={office ? undefined : overlay}
        view={{ ...view, onViewChange: id => { setNoteView(null); view.onViewChange(id) } }}
        onPreviewSelection={writable ? setWebSelection : undefined} />
    </DocumentReview>
    {error && <div className="review-load-error">
      <Notice tone="error">{error}</Notice>
      <Button size="sm" variant="quiet" aria-label="重试加载标注" onClick={refresh}><RefreshCw size={14}/></Button>
    </div>}
  </div>
}
