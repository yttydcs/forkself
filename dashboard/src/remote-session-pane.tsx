import { useCallback, useEffect, useRef, useState } from 'react'
import { LazyBoundary, lazyRetryable } from './lazy-boundary'
import type { ReactNode } from 'react'
import { ExternalLink, Plus, RefreshCw, SquareTerminal } from 'lucide-react'
import type { RemoteSession } from './remote-contract'
import { EnsureToastProvider, useToast } from './toast'
import type { RemoteWorkspace } from './use-remote-workspace'
import { getRemoteStream } from './remote-stream'
import { Button, Notice, Tooltip } from './ui'
import { RemoteSessionActions } from './remote-session-actions'
import { errorMessage } from './use-platform'
import './remote-workspace.css'

const Terminal = lazyRetryable(() => import('./remote-terminal'))
export const remoteStatusNames: Record<RemoteSession['status'], string> = { connecting: '连接中', active: '已连接', closed: '已结束', failed: '连接失败', lost: '连接丢失' }

type RemoteSessionPaneProps = {
  remote: RemoteWorkspace
  sessionId: string
  active: boolean
  leadingAction?: ReactNode
  actions?: ReactNode
  onPopout?: () => void
  onNew: (session: RemoteSession) => void
  onReconnect?: (session: RemoteSession) => void | Promise<void>
}

export function RemoteSessionPane(props: RemoteSessionPaneProps) {
  return (
    <EnsureToastProvider>
      <RemoteSessionPaneContent {...props} />
    </EnsureToastProvider>
  )
}

function RemoteSessionPaneContent({ remote, sessionId, active, leadingAction, actions, onPopout, onNew, onReconnect }: RemoteSessionPaneProps) {
  const toast = useToast()
  const session = remote.sessions.find(item => item.id === sessionId)
  const [error, setError] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [reload, setReload] = useState(0)
  const deleted = remote.isDeleted(sessionId)

  const pushNotice = useCallback((message: string) => {
    toast.warning(message)
  }, [toast])

  useEffect(() => {
    setError(null)
    setConnected(false)
    setConnecting(false)
    setReconnecting(false)
    setReload(0)
  }, [remote.identity, sessionId])

  useEffect(() => {
    if (!remote.api || !remote.enabled || session || deleted) return
    const controller = new AbortController()
    const api = remote.api
    const identity = remote.identity
    void api.remoteSession(sessionId, controller.signal)
      .then(value => {
        if (!controller.signal.aborted && api.identityKey === identity && api.accountVerified) remote.updateSession(value)
      })
      .catch(caught => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
    return () => controller.abort()
  }, [remote.api, remote.identity, remote.enabled, sessionId, Boolean(session), deleted, reload])

  function unavailable(content: ReactNode) {
    return (
      <section className="remote-pane" aria-label="远程会话">
        <header className="remote-pane-header">
          <div className="remote-pane-title">
            {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
            <SquareTerminal size={16} aria-hidden="true" />
            <strong>远程会话</strong>
          </div>
          <div className="remote-pane-actions">{actions ? <div className="remote-inline-actions">{actions}</div> : null}</div>
        </header>
        <div className="pane-unavailable">{content}</div>
      </section>
    )
  }

  if (!remote.enabled || !remote.api) return unavailable(<Notice>请先登录个人账户以使用远程会话。</Notice>)
  if (deleted) return unavailable(<p role="status">此远程会话记录已删除。</p>)
  if (!session) {
    return unavailable(
      error ? (
        <Notice tone="error">
          {error}
          <Button variant="quiet" size="sm" onClick={() => setReload(value => value + 1)}>重新读取</Button>
        </Notice>
      ) : (
        <p className="muted-note" role="status">正在读取远程会话…</p>
      ),
    )
  }

  const device = remote.devices.find(item => item.id === session.deviceId)
  const live = session.status === 'active' || session.status === 'connecting'
  const disconnected = session.status === 'failed' || session.status === 'lost' || session.status === 'closed'
  const canReconnect = Boolean(disconnected && onReconnect && device)
  const showFeedback = Boolean(error || session.error || (session.hostKeyChallenge && device) || canReconnect || (session.status === 'failed' && device))

  async function handleReconnect() {
    if (!onReconnect || !session || reconnecting) return
    setReconnecting(true)
    try {
      await onReconnect(session)
    } finally {
      setReconnecting(false)
    }
  }

  return (
    <section className="remote-pane" aria-label={session.kind === 'kubernetes_logs' ? '容器日志' : '远程终端'}>
      <header className="remote-pane-header">
        <div className="remote-pane-title">
          {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
          <SquareTerminal size={16} aria-hidden="true" />
          <Tooltip content={session.title}>
            <strong>{session.title}</strong>
          </Tooltip>
          <span className={`remote-state remote-${session.status}`} role="status" aria-label={remoteStatusNames[session.status]}>
            <i aria-hidden="true" />
            {remoteStatusNames[session.status]}
          </span>
        </div>
        <div className="remote-pane-actions">
          {canReconnect ? (
            <Button
              variant="quiet"
              size="sm"
              aria-label="重新连接"
              title="重新建立远程连接"
              disabled={reconnecting}
              onClick={() => void handleReconnect()}
            >
              <RefreshCw size={14} className={reconnecting ? 'is-spinning' : undefined} aria-hidden="true" />
              <span>{reconnecting ? '连接中…' : '重新连接'}</span>
            </Button>
          ) : null}
          {!connected && live ? (
            <Button
              variant="quiet"
              className="icon-button"
              aria-label="重新连接视图"
              title="重新连接视图"
              disabled={connecting}
              onClick={() => getRemoteStream(remote.api!, session).reconnect()}
            >
              <RefreshCw size={14} aria-hidden="true" />
            </Button>
          ) : null}
          {onPopout && !actions ? (
            <Button variant="quiet" className="icon-button" title="在独立窗口打开" aria-label="在独立窗口打开远程会话" onClick={onPopout}>
              <ExternalLink size={14} aria-hidden="true" />
            </Button>
          ) : null}
          {device && session.kind !== 'kubernetes_logs' ? (
            <Button variant="quiet" className="icon-button" aria-label="新建终端" title="新建终端" onClick={() => onNew(session)}>
              <Plus size={14} aria-hidden="true" />
            </Button>
          ) : null}
          <RemoteSessionActions remote={remote} session={session} inline />
          {actions ? <div className="remote-inline-actions">{actions}</div> : null}
        </div>
      </header>
      {session.target ? (
        <Tooltip content={session.target.podUid}>
          <div className="remote-scope">
            {session.target.namespace} / {session.target.podName} / {session.target.container}
          </div>
        </Tooltip>
      ) : null}
      {showFeedback ? (
        <div className="remote-feedback">
          <Notice tone={error || session.error || session.status === 'failed' || session.status === 'lost' ? 'error' : 'warning'}>
            {error || session.error || (session.hostKeyChallenge && device ? '需要核对 SSH 主机指纹。' : remoteStatusNames[session.status])}
            {canReconnect ? (
              <Button size="sm" variant="quiet" disabled={reconnecting} onClick={() => void handleReconnect()}>
                {reconnecting ? '正在重连…' : '重新连接'}
              </Button>
            ) : null}
            {session.status === 'failed' && device ? (
              <Button size="sm" variant="quiet" onClick={() => remote.configure(device)}>
                连接设置
              </Button>
            ) : null}
            {session.hostKeyChallenge && device ? (
              <Button size="sm" variant="quiet" onClick={() => remote.setTrust({ device, challenge: session.hostKeyChallenge! })}>
                核对主机指纹
              </Button>
            ) : null}
          </Notice>
        </div>
      ) : null}
      {session.kind === 'kubernetes_logs' ? (
        <RemoteLogs
          remote={remote}
          session={session}
          onNotice={pushNotice}
          onConnection={(connected, connecting) => { setConnected(connected); setConnecting(connecting) }}
        />
      ) : (
        <LazyBoundary fallback={<p className="remote-feedback">正在载入终端…</p>} label="远程终端" compact>
          <Terminal
            api={remote.api}
            session={session}
            active={active && live}
            onState={remote.updateSession}
            onNotice={pushNotice}
            onConnection={(connected, connecting) => { setConnected(connected); setConnecting(connecting) }}
          />
        </LazyBoundary>
      )}
    </section>
  )
}

function RemoteLogs({ remote, session, onNotice, onConnection }: {
  remote: RemoteWorkspace
  session: RemoteSession
  onNotice: (message: string) => void
  onConnection: (connected: boolean, connecting: boolean) => void
}) {
  const [text, setText] = useState('')
  const callbacks = useRef({ onNotice, onConnection, onState: remote.updateSession })
  callbacks.current = { onNotice, onConnection, onState: remote.updateSession }

  useEffect(() => {
    setText('')
    let decoder = new TextDecoder()
    const stream = getRemoteStream(remote.api!, session)
    const token = Symbol()
    return stream.subscribe(token, event => {
      if (event.type === 'output') setText(previous => (previous + decoder.decode(event.data, { stream: true })).slice(-256 * 1024))
      else if (event.type === 'clear') { decoder = new TextDecoder(); setText('') }
      else if (event.type === 'state') callbacks.current.onState(event.session)
      else if (event.type === 'notice') callbacks.current.onNotice(event.message)
      else callbacks.current.onConnection(event.connected, event.connecting)
    })
  }, [remote.api, session.id, session.epoch])

  return <pre className="remote-log-output" tabIndex={0} aria-label="日志输出">{text || '等待日志输出…'}</pre>
}
