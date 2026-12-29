import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Camera, ChevronDown, ExternalLink, History, ImagePlus, Link, RefreshCw } from 'lucide-react'
import { AttachmentPane } from './conversation-attachments'
import { regionCapture, tabCapture } from './web-capture'
import { useWebStill, type SaveWebStill } from './use-web-still'
import { previewPermissions } from './isolated-html-document'
import { reviewSnapshotSource, SnapshotDialog, type ReviewSnapshotTarget } from './review-snapshot'
import { ActionMenu, Button, Notice, Tooltip } from './ui'
import './live-web-preview.css'

type Props = {
  url: string
  target: ReviewSnapshotTarget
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
  return <WebEntry key={JSON.stringify([api.origin, sessionId, projectId, props.url])} {...props} />
}

function WebEntry(props: Props) {
  const { api } = props.target
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const [openedAs] = useState(identity)
  if (props.active === false) return null
  // A stale link from the previous account must not be requested again.
  return <WebPane key={identity} {...props} url={identity === openedAs ? props.url : ''} />
}

function WebPane({ url, target, actions, leadingAction, onCapture }: Props) {
  const [entry, setEntry] = useState(() => entryUrl(url, target.api.origin))
  const [editing, setEditing] = useState(!entry)
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState<'history' | 'image'>()
  const frame = useRef<HTMLIFrameElement>(null)
  const { busy, error, tools, body, heading, hasDraft, resume, capture, reset } = useWebStill(target, onCapture)
  const canCapture = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  const canCrop = !!regionCapture()

  function startCapture(external: boolean) {
    if (!frame.current || busy) return
    if (!canCapture) return setDialog('image')
    void capture(tabCapture(external ? undefined : frame.current))
  }

  const history = <Button variant="quiet" className="icon-button" aria-label="本会话图片" title="本会话图片"
    disabled={!!busy} onClick={() => setDialog('history')}><History size={15} aria-hidden /></Button>

  const controls = tools ?? <div className="attachment-preview-tools">
    {entry && !editing && <>
      <div className="live-web-capture">
        <Button size="sm" variant="primary" disabled={!!busy} onClick={() => startCapture(!canCrop)}>
          <Camera size={15} aria-hidden />{busy ? '正在截取画面' : '标注当前画面'}
        </Button>
        <ActionMenu label="其他截图方式" icon={<ChevronDown size={15} aria-hidden />} items={[
          ...(canCapture ? [{ id: 'tab', label: '选择外部标签页', icon: <ExternalLink size={15} />,
            disabled: !!busy, onSelect: () => startCapture(true) }] : []),
          { id: 'image', label: '粘贴或选择截图', icon: <ImagePlus size={15} />,
            disabled: !!busy, onSelect: () => setDialog('image') },
        ]} />
      </div>
    </>}
    {editing && hasDraft && <Button size="sm" variant="quiet" disabled={!!busy} onClick={resume}>查看静态画面</Button>}
    {history}
  </div>

  return <AttachmentPane title={heading ?? (entry ? '入口 · ' + entry.host : '网页预览')}
    leadingAction={leadingAction} actions={<>{controls}{actions}</>}>
    <div className="live-web-preview">
      {entry && <div className="live-web-site" inert={!!body || editing} aria-hidden={!!body || editing}>
        <iframe key={revision} ref={frame} title="网页实时预览" sandbox="allow-scripts"
          allow={previewPermissions} referrerPolicy="no-referrer" src={entry.href} />
        <div className="live-web-bar">
          <div className="live-web-hint">
            <span>{canCrop ? '选择当前标签页，仅截取网页区域。' : canCapture
              ? '请在新标签页打开网页，再选择该标签页。' : '请先截图，再粘贴或选择图片。'}</span>
            {hasDraft && <Button variant="quiet" size="sm" disabled={!!busy}
              onClick={resume}>查看静态画面</Button>}
          </div>
          <div className="attachment-preview-tools">
            <Button variant="quiet" aria-label="更换网址" title="更换网址" disabled={!!busy}
              onClick={() => setEditing(true)}><Link size={15} aria-hidden /></Button>
            <Button variant="quiet" aria-label="刷新入口网页" title="刷新入口网页" disabled={!!busy}
              onClick={() => setRevision(value => value + 1)}><RefreshCw size={15} aria-hidden /></Button>
            <Tooltip content="无法预览？在新标签页打开入口网址">
              <a className="button button-quiet" aria-label="在新标签页打开入口网址" href={entry.href}
                target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"><ExternalLink size={15} aria-hidden /></a>
            </Tooltip>
          </div>
        </div>
      </div>}
      {editing && !body && <EntryForm controller={target.api.origin} invalid={!entry && !!url}
        cancel={entry ? () => setEditing(false) : undefined} open={value => {
          reset()
          setEntry(value)
          setRevision(value => value + 1)
          setEditing(false)
        }} />}
      {body}
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {dialog && <SnapshotDialog {...target} mode={dialog} onImage={dialog === 'image' ? capture : undefined} close={() => setDialog(undefined)} />}
  </AttachmentPane>
}

function EntryForm({ controller, invalid, open, cancel }: {
  controller: string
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
        <input type="url" name="address" placeholder="https://" autoComplete="off" spellCheck={false} required
          autoFocus={!!cancel} onChange={() => setError(false)} aria-invalid={error} />
      </label>
      {error && <Notice tone="error">请输入外部 HTTP 或 HTTPS 网址，不能包含用户名或密码。</Notice>}
      <span className="field-hint">工作台不会保存入口网址。网页跳转后，入口网址保持不变。</span>
      <div className="dialog-actions">
        {cancel && <Button onClick={cancel}>取消</Button>}
        <Button type="submit" variant="primary">打开网页</Button>
      </div>
    </form>
  </div>
}
