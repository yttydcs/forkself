import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { PlatformApi } from './api'
import type { RemoteSession } from './remote-contract'
import { getRemoteStream } from './remote-stream'
import '@xterm/xterm/css/xterm.css'

export default function RemoteTerminal({ api, session, active, onState, onNotice, onConnection }: { api: PlatformApi; session: RemoteSession; active: boolean; onState: (session: RemoteSession) => void; onNotice: (message: string) => void; onConnection: (connected: boolean, connecting: boolean) => void }) {
  const host = useRef<HTMLDivElement>(null), token = useRef(Symbol()), runtime = useRef<{ terminal: Terminal; fit: FitAddon; stream: ReturnType<typeof getRemoteStream> } | null>(null)
  const callbacks = useRef({ onState, onNotice, onConnection }); callbacks.current = { onState, onNotice, onConnection }
  const activeRef = useRef(active); activeRef.current = active
  useEffect(() => {
    const terminal = new Terminal({ fontSize: 13, cursorBlink: true, scrollback: 3000, convertEol: false, disableStdin: !activeRef.current, linkHandler: { activate: () => {} }, theme: { background: '#141414', foreground: '#e5e5e5', cursor: '#e5e5e5' } })
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(host.current!)
    // Consume terminal clipboard and hyperlink controls without side effects.
    const clipboard = terminal.parser.registerOscHandler(52, () => true)
    const hyperlinks = terminal.parser.registerOscHandler(8, () => true)
    const stream = getRemoteStream(api, session)
    runtime.current = { terminal, fit, stream }
    const resize = () => { if (host.current?.clientWidth && host.current.clientHeight) { fit.fit(); if (activeRef.current) stream.resize(token.current, terminal.cols, terminal.rows) } }
    const off = stream.subscribe(token.current, event => { if (event.type === 'output') terminal.write(event.data); else if (event.type === 'clear') terminal.reset(); else if (event.type === 'state') { callbacks.current.onState(event.session); resize() } else if (event.type === 'notice') callbacks.current.onNotice(event.message); else callbacks.current.onConnection(event.connected, event.connecting) })
    stream.focus(token.current, activeRef.current)
    const data = terminal.onData(text => { if (activeRef.current && terminal.element?.contains(document.activeElement) && document.hasFocus()) stream.input(token.current, text) })
    const observer = new ResizeObserver(resize); observer.observe(host.current!); resize(); if (activeRef.current) terminal.focus()
    return () => { observer.disconnect(); off(); data.dispose(); clipboard.dispose(); hyperlinks.dispose(); terminal.dispose(); runtime.current = null }
  }, [api, session.id, session.epoch])
  useEffect(() => { const current = runtime.current; if (!current) return; current.stream.focus(token.current, active); current.terminal.options.disableStdin = !active; if (host.current?.clientWidth && host.current.clientHeight) { current.fit.fit(); if (active) current.stream.resize(token.current, current.terminal.cols, current.terminal.rows) }; if (active) current.terminal.focus() }, [active])
  return <div className="remote-terminal" ref={host} aria-label={`${session.title} 终端`} onFocus={() => runtime.current?.stream.focus(token.current, activeRef.current)} />
}
