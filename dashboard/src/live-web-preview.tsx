import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { BookmarkPlus, Camera, ChevronDown, ExternalLink, ImagePlus, Link, RefreshCw, Scan } from 'lucide-react'
import { AttachmentPane } from './conversation-attachments'
import { regionCapture, tabCapture } from './web-capture'
import { useWebStill, type SaveWebStill } from './use-web-still'
import { previewPermissions } from './isolated-html-document'
import { reviewSnapshotSource, SessionPicturesButton, SnapshotDialog, type ReviewSnapshotTarget } from './review-snapshot'
import { ActionMenu, Button, Notice, Tooltip } from './ui'
import './live-web-preview.css'

type Props = {
  url: string
  target: ReviewSnapshotTarget
  pageKey?: string
  title?: string
  persisted?: boolean
  headerExtra?: ReactNode
  onRequireSession?: () => void
  onSaveUrl?: (nextUrl: string) => Promise<void> | void
  onEntryChange?: (currentUrl: string) => void
  onSaveToSidebar?: (currentUrl: string) => Promise<void> | void
  onCapture?: SaveWebStill
  leadingAction?: ReactNode
  actions?: ReactNode
  active?: boolean
}

function entryUrl(value: string, controller: string) {
  const url = reviewSnapshotSource(value.trim())
  if (url && url.origin !== window.location.origin && url.origin !== new URL(controller).origin) return url
}

export function LiveWebPreview(props: Props) {
  const { api, sessionId, projectId } = props.target
  const scopeKey = props.pageKey
    ? JSON.stringify([api.origin, 'page', props.pageKey, props.persisted ? props.url : 'ephemeral'])
    : JSON.stringify([api.origin, sessionId, projectId, props.url])
  return <WebEntry key={scopeKey} {...props} />
}

function WebEntry(props: Props) {
  const { api } = props.target
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const [openedAs] = useState(identity)
  if (props.active === false) return null
  // A stale link from the previous account must not be requested again.
  return <WebPane key={identity} {...props} url={identity === openedAs ? props.url : ''} />
}

function WebPane({
  url,
  target,
  title,
  persisted = false,
  headerExtra,
  onRequireSession,
  onSaveUrl,
  onEntryChange,
  onSaveToSidebar,
  actions,
  leadingAction,
  onCapture,
}: Props) {
  const [entry, setEntry] = useState(() => entryUrl(url, target.api.origin))
  const [editing, setEditing] = useState(!entry)
  const [revision, setRevision] = useState(0)
  const [addingImage, setAddingImage] = useState(false)
  const [savingSidebar, setSavingSidebar] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const { busy, error, tools, body, heading, hasDraft, resume, capture, reset } = useWebStill(target, onCapture)
  const lastSessionRef = useRef(target.sessionId)
  useEffect(() => {
    if (lastSessionRef.current !== target.sessionId) {
      lastSessionRef.current = target.sessionId
      reset()
    }
  }, [target.sessionId, reset])

  const hasBoundSession = Boolean(target.sessionId)
  const canCapture = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  const canCrop = !!regionCapture()

  function startCapture(external: boolean) {
    if (!hasBoundSession) {
      onRequireSession?.()
      return
    }
    if (!frame.current || busy) return
    if (!canCapture) return setAddingImage(true)
    void capture(tabCapture(external ? undefined : frame.current))
  }

  const captureHint = !hasBoundSession
    ? '请先选择接收标注的对话或开启分屏对话'
    : canCrop
      ? '标注当前画面，授权时请选择当前工作台标签页'
      : canCapture
        ? '选择外部标签页并截取画面'
        : '粘贴或选择截图'

  const controls = tools ?? <div className="attachment-preview-tools live-web-tools">
    {headerExtra}
    {hasBoundSession && hasDraft && <Button size="sm" variant="quiet" title="查看静态画面" aria-label="查看静态画面" disabled={!!busy}
      onClick={resume}><Scan size={15} aria-hidden /></Button>}
    {entry && !editing && <div className="live-web-capture">
      <Button size="sm" variant="quiet" title={captureHint} aria-label="标注当前画面"
        disabled={!!busy || (!hasBoundSession && !onRequireSession)} onClick={() => startCapture(!canCrop)}>
        <Camera size={15} aria-hidden /><span>{busy ? '截取中' : '标注'}</span>
      </Button>
      {hasBoundSession && canCapture && <ActionMenu label="其他截图方式" icon={<ChevronDown size={13} aria-hidden />} items={[
        ...(canCrop ? [{ id: 'tab', label: '选择外部标签页', icon: <ExternalLink size={15} />,
          disabled: !!busy, onSelect: () => startCapture(true) }] : []),
        { id: 'image', label: '粘贴或选择截图', icon: <ImagePlus size={15} />,
          disabled: !!busy, onSelect: () => setAddingImage(true) },
      ]} />}
    </div>}
    {hasBoundSession && <SessionPicturesButton {...target} disabled={!!busy} />}
  </div>

  const defaultHeading = title || (entry ? '入口 · ' + entry.host : '网页预览')

  return <AttachmentPane title={heading ?? defaultHeading}
    leadingAction={leadingAction} actions={<>{controls}{actions}</>}>
    <div className="live-web-preview">
      {entry && <div className="live-web-site" inert={!!body || editing} aria-hidden={!!body || editing}>
        <iframe key={revision} ref={frame} title="网页实时预览" sandbox="allow-scripts"
          allow={previewPermissions} referrerPolicy="no-referrer" src={entry.href} />
        <div className="live-web-bar">
          <span className="live-web-hint">{!hasBoundSession
            ? '点击右上角「分屏对话」或选择目标对话后即可截图标注迭代'
            : canCrop
              ? '定格时请选择当前标签页'
              : canCapture
                ? '请在新标签页打开后截取画面'
                : '可直接粘贴或选择截图'}</span>
          <div className="attachment-preview-tools">
            {!persisted && onSaveToSidebar && (
              <Button variant="quiet" aria-label="保存到左侧栏" title="保存到左侧栏长期使用" disabled={!!busy || savingSidebar}
                onClick={async () => {
                  setSavingSidebar(true)
                  try {
                    await onSaveToSidebar(entry.href)
                  } finally {
                    setSavingSidebar(false)
                  }
                }}>
                <BookmarkPlus size={15} aria-hidden />
              </Button>
            )}
            {(!persisted || onSaveUrl) && (
              <Button variant="quiet" aria-label="更换网址" title="更换网址" disabled={!!busy}
                onClick={() => setEditing(true)}><Link size={15} aria-hidden /></Button>
            )}
            <Button variant="quiet" aria-label="刷新入口网页" title="刷新入口网页" disabled={!!busy}
              onClick={() => setRevision(value => value + 1)}><RefreshCw size={15} aria-hidden /></Button>
            <Tooltip content="无法预览？在新标签页打开入口网址">
              <a className="button button-quiet" aria-label="在新标签页打开入口网址" href={entry.href}
                target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"><ExternalLink size={15} aria-hidden /></a>
            </Tooltip>
          </div>
        </div>
      </div>}
      {editing && !body && <EntryForm controller={target.api.origin} persisted={persisted} defaultAddress={persisted ? entry?.href : undefined}
        invalid={!entry && !!url} cancel={entry ? () => setEditing(false) : undefined} open={value => {
          reset()
          setEntry(value)
          setRevision(current => current + 1)
          setEditing(false)
          onEntryChange?.(value.href)
          if (persisted && onSaveUrl && value.href !== entry?.href) {
            void onSaveUrl(value.href)
          }
        }} />}
      {body}
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {addingImage && hasBoundSession && <SnapshotDialog {...target} onImage={capture} close={() => setAddingImage(false)} />}
  </AttachmentPane>
}

function EntryForm({ controller, persisted, defaultAddress, invalid, open, cancel }: {
  controller: string
  persisted?: boolean
  defaultAddress?: string
  invalid: boolean
  open: (url: URL) => void
  cancel?: () => void
}) {
  const [error, setError] = useState(invalid)
  return <div className="live-web-entry">
    <form className="form" noValidate onSubmit={event => {
      event.preventDefault()
      const address = new FormData(event.currentTarget).get('address')
      const value = typeof address === 'string' && entryUrl(address, controller)
      if (value) open(value)
      else setError(true)
    }}>
      <label>入口网址
        <input type="url" name="address" defaultValue={defaultAddress} placeholder="https://" autoComplete="off" spellCheck={false} required
          autoFocus={!!cancel} onChange={() => setError(false)} aria-invalid={error} />
      </label>
      {error && <Notice tone="error">请输入外部 HTTP 或 HTTPS 网址，不能包含用户名或密码。</Notice>}
      <span className="field-hint">{persisted
        ? '修改后将同步更新此网页入口地址。网页内跳转后，入口网址保持不变。'
        : '工作台不会保存入口网址。网页跳转后，入口网址保持不变。'}</span>
      <div className="dialog-actions">
        {cancel && <Button onClick={cancel}>取消</Button>}
        <Button type="submit" variant="primary">{persisted ? '保存并打开' : '打开网页'}</Button>
      </div>
    </form>
  </div>
}
