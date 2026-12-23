import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { MessageSquarePlus, RefreshCw, X } from 'lucide-react'
import { ApiError, PlatformApi, newReviewGuest } from './api'
import type { ReviewData, ReviewOwner, ReviewRegion, ReviewTarget } from './attachment-review-contract'
import { mediaTypeOf } from './attachment-preview'
import { AttachmentPreview, deliveredPreview, type AttachmentPreviewProps } from './conversation-attachments'
import { ReviewInvites } from './review-invites'
import { ReviewNotes, type NoteView } from './review-notes'
import { ReviewSnapshotButton } from './review-snapshot'
import type { MessageAttachment } from './types'
import { Button, Notice } from './ui'
import { ShareButton } from './share-button'
import { useAttachmentReview } from './use-attachment-review'
import { errorMessage } from './use-platform'
import './attachment-review.css'

export type ReviewActions = {
  projectId?: string
  onDraft?: (text: string, file?: MessageAttachment) => void
  onSnapshot?: (file: MessageAttachment) => void
}

type OwnerPreview = AttachmentPreviewProps & ReviewActions & {
  api: PlatformApi
  target: ReviewOwner
  snapshot?: ReviewData
}

export function ReviewableAttachment({ api, target, snapshot, projectId, onDraft, onSnapshot, ...preview }: OwnerPreview) {
  const { sessionId, assetId } = target
  const owner = useMemo(() => ({ sessionId, assetId }), [sessionId, assetId])
  const [open, setOpen] = useState(!!snapshot)
  const [sharing, setSharing] = useState(false)
  const review = useAttachmentReview(api, owner, open || sharing, snapshot)
  const closeShare = () => setSharing(false)
  const actions = <div className="conversation-actions">
    <ShareButton subject="预览" shared={!!review.data?.invites.length} onClick={() => setSharing(true)} />
    {preview.actions}
  </div>
  return <>
    <Surface api={api} target={owner} review={review} preview={{ ...preview, actions }} open={open} setOpen={setOpen}
      projectId={projectId} onSnapshot={onSnapshot} onDraft={onDraft && (text => onDraft(text, snapshot?.file))} />
    {sharing && <ReviewInvites api={api} target={owner} projectId={projectId} invites={review.data?.invites ?? []}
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
  const review = useAttachmentReview(api, target, true)
  const { data, error, refresh } = review
  const [url, setUrl] = useState('')
  const [fileError, setFileError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const kind = data && deliveredPreview(data.file)
  useEffect(() => {
    if (!kind) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    api.reviewContent(target, controller.signal, kind === 'archive').then(blob => {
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
      ? <Surface api={api} target={target} review={review} open preview={{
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
  open: boolean
  setOpen?: (open: boolean) => void
}

function Surface({ api, target, review, preview, open, setOpen, onDraft, onSnapshot, projectId }: SurfaceProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [placing, setPlacing] = useState(false)
  const [region, setRegion] = useState<ReviewRegion>()
  const [selection, select] = useState<string>()
  const [noteView, setNoteView] = useState<NoteView>(null)
  const { data, error, save, fail, refresh } = review
  const owner = 'sessionId' in target
  const kind = deliveredPreview(preview.attachment)
  const spatial = kind === 'image' || kind === 'model'
  const web = mediaTypeOf(preview.attachment) === 'text/html' || /\.html?$/i.test(preview.attachment.name ?? '')
  const pins = useMemo(() => data?.notes.flatMap((note, i) =>
    note.region ? [{ ...note.region, id: note.id, number: i + 1, label: note.text.slice(0, 100), resolved: note.resolved }] : []) ?? [], [data])
  const temporaryPin = 'pending-annotation'
  function getQuote() {
    const stage = ref.current?.querySelector('.attachment-preview-stage')
    const range = window.getSelection()
    if (!range || !stage?.contains(range.anchorNode) || !stage.contains(range.focusNode)) return ''
    return range.toString().trim()
  }
  function closeBar() {
    setNoteView(null)
    setPlacing(false)
    setOpen?.(false)
  }
  const snapshotButton = owner && !spatial && onSnapshot && <ReviewSnapshotButton api={api} sessionId={target.sessionId} projectId={projectId}
    web={web} sourceName={preview.attachment.name} onReady={onSnapshot} />
  const actions = owner && <>
    {snapshotButton}
    <Button size="sm" variant="quiet" aria-label={web ? '标注源码' : '标注'} title={web ? '标注源码' : '标注'} onClick={() => setOpen?.(true)}>
      <MessageSquarePlus size={15}/><span>{web ? '标注源码' : '标注'}</span>
    </Button>
  </>
  const bar = (open || data) && <div className="review-dock" hidden={!open}>
    <div className="review-dock-body">
      {error && <div className="review-dock-status">
        <Notice tone="error">{error}</Notice>
        <Button size="sm" variant="quiet" aria-label="重试加载标注" onClick={refresh}><RefreshCw size={14}/></Button>
        {!data && owner && <Button size="sm" variant="quiet" aria-label="关闭标注" onClick={closeBar}><X size={14}/></Button>}
      </div>}
      {!data && !error && <div className="review-dock-status" role="status">正在加载标注…</div>}
      {data && <ReviewNotes api={api} target={target} data={data} selection={selection} select={select}
        snapshotButton={web && snapshotButton}
        view={noteView} setView={setNoteView}
        region={region} changeRegion={setRegion} placing={placing} setPlacing={setPlacing}
        getQuote={getQuote} save={save} fail={fail} onDraft={onDraft} refresh={refresh} onClose={owner ? closeBar : undefined} />}
    </div>
  </div>
  return <div ref={ref} className="review-host" onKeyDownCapture={event => {
    if (!spatial || event.defaultPrevented || event.nativeEvent.isComposing || event.repeat ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
      (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable=true], dialog'))) return
    if (event.key.toLowerCase() === 'c' && (owner || data?.permission === 'comment')) {
      event.preventDefault()
      event.stopPropagation()
      setOpen?.(true)
      setNoteView(null)
      setPlacing(!open || !placing)
    } else if (event.key === 'Escape' && (placing || noteView) &&
      !(event.target instanceof Element && event.target.closest('.review-bar'))) {
      event.preventDefault()
      event.stopPropagation()
      setPlacing(false)
      setNoteView(null)
    }
  }}>
    <AttachmentPreview {...preview} previewActions={actions} reviewBar={bar} reviewing={open}
      imageReview={open && spatial && data ? {
        dismissNote: noteView ? () => setNoteView(null) : undefined,
        pins: region ? [...pins, { ...region, number: data.notes.length + 1, id: temporaryPin }] : pins,
        selectedId: noteView === 'single' ? selection : region ? temporaryPin : undefined, placing,
        onSelect: id => {
          if (id === temporaryPin) {
            ref.current?.querySelector<HTMLTextAreaElement>('.review-bar-input')?.focus()
            return
          }
          select(id)
          setPlacing(false)
          setNoteView('single')
        },
        onPlace: next => {
          setRegion(next)
          setPlacing(false)
        },
      } : undefined} />
  </div>
}
