import type { PlatformApi } from './api'
import { parseRemoteSession, remoteObject, remoteStreamUrl } from './remote-contract'
import type { RemoteSession } from './remote-contract'

export type RemoteStreamEvent = { type: 'output'; data: Uint8Array; sequence: number } | { type: 'state'; session: RemoteSession } | { type: 'notice'; message: string } | { type: 'connection'; connected: boolean; connecting: boolean } | { type: 'clear' }
type Reader = { active: boolean; receive: (event: RemoteStreamEvent) => void }
const pools = new WeakMap<PlatformApi, Map<string, RemoteStream>>()
export function decodeRemoteBytes(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length > 43_692 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error('远程输出编码无效。')
  const raw = atob(value)
  if (!raw.length || raw.length > 32_768) throw new Error('远程输出超出单次限制。')
  return Uint8Array.from(raw, character => character.charCodeAt(0))
}
function base64(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)) }
export function getRemoteStream(api: PlatformApi, session: RemoteSession): RemoteStream {
  let map = pools.get(api)
  if (!map) { map = new Map(); pools.set(api, map) }
  const key = `${api.identityKey}:${session.id}:${session.epoch}`
  let stream = map.get(key)
  if (!stream) { stream = new RemoteStream(api, session, () => map!.delete(key)); map.set(key, stream) }
  return stream
}
export class RemoteStream {
  private readonly identity: string
  private readonly readers = new Map<symbol, Reader>()
  private readonly unsubscribers: (() => void)[]
  private socket: WebSocket | null = null
  private request: AbortController | null = null
  private generation = 0
  private sequence = 0
  private buffer: { data: Uint8Array; sequence: number }[] = []
  private bufferedBytes = 0
  private bufferDropped = false
  private connected = false
  private connecting = false
  private started = false
  private releaseTimer?: number
  constructor(private readonly api: PlatformApi, private session: RemoteSession, private readonly release: () => void) {
    this.identity = api.identityKey
    const guard = () => { if (!this.valid()) { this.detach(); this.buffer = []; this.bufferedBytes = 0; this.sequence = 0; this.bufferDropped = false; this.emit({ type: 'clear' }); this.notice('账户状态已变化，连接视图已暂停。') } }
    this.unsubscribers = [api.subscribeIdentity(guard), api.subscribeAccountBoundary(guard)]
  }
  private valid() { return this.api.identityKey === this.identity && this.api.accountVerified && !this.api.hasLegacyCredential }
  private emit(event: RemoteStreamEvent) { for (const reader of this.readers.values()) reader.receive(event) }
  private notice(message: string) { this.emit({ type: 'notice', message }) }
  subscribe(token: symbol, receive: Reader['receive']) {
    clearTimeout(this.releaseTimer); this.readers.set(token, { active: false, receive })
    receive({ type: 'state', session: this.session }); receive({ type: 'connection', connected: this.connected, connecting: this.connecting })
    if (this.bufferDropped) receive({ type: 'notice', message: '较早的输出已超出保留范围。' })
    for (const chunk of this.buffer) receive({ type: 'output', ...chunk })
    if (!this.started && (['connecting', 'active'].includes(this.session.status) || this.session.kind === 'kubernetes_logs' && this.session.status === 'closed')) { this.started = true; void this.connect() }
    return () => { this.readers.delete(token); if (!this.readers.size) this.releaseTimer = window.setTimeout(() => { if (!this.readers.size) this.dispose() }, 0) }
  }
  focus(token: symbol, active: boolean) { const reader = this.readers.get(token); if (!reader) return; if (active) for (const value of this.readers.values()) value.active = false; reader.active = active }
  private canWrite(token: symbol) { return this.readers.get(token)?.active && this.valid() && this.connected && this.session.status === 'active' && this.session.kind !== 'kubernetes_logs' && this.socket?.readyState === WebSocket.OPEN }
  input(token: symbol, text: string) {
    if (!this.canWrite(token)) return
    const bytes = new TextEncoder().encode(text)
    if (bytes.length > 65_536 || this.socket!.bufferedAmount > 65_536) { this.notice('输入量过大或连接拥堵，请分段输入。未发送的内容不会自动重试。'); return }
    try { for (let offset = 0; offset < bytes.length; offset += 16_384) this.socket!.send(JSON.stringify({ type: 'input', data: base64(bytes.subarray(offset, offset + 16_384)) })) } catch { this.notice('输入是否送达尚未确认，平台不会自动重发。'); this.detach() }
  }
  resize(token: symbol, cols: number, rows: number) { if (this.canWrite(token) && Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) this.socket!.send(JSON.stringify({ type: 'resize', cols: Math.min(cols, 500), rows: Math.min(rows, 500) })) }
  reconnect() { if (!this.valid()) { this.notice('请先确认资源所有者账户。'); return }; if (!['active', 'connecting'].includes(this.session.status)) { this.notice('远程会话已经结束，请明确新建终端。'); return }; this.detach(); void this.connect() }
  private async connect() {
    if (!this.valid() || this.connecting) return
    const controller = new AbortController(), generation = ++this.generation
    this.request = controller; this.connecting = true; this.emit({ type: 'connection', connected: false, connecting: true })
    const current = () => this.valid() && !controller.signal.aborted && generation === this.generation
    try {
      let attach = await this.api.attachRemoteSession(this.session.id, this.session.epoch, controller.signal)
      if (!current()) return
      const socket = new WebSocket(remoteStreamUrl(this.api.origin, this.session.id)); this.socket = socket
      socket.onopen = () => { if (!current() || Date.parse(attach.expiresAt) <= Date.now()) { socket.close(); return }; socket.send(JSON.stringify({ type: 'attach', ticket: attach.ticket, ...(this.sequence ? { lastSequence: this.sequence } : {}) })); attach = { ticket: '', expiresAt: '', epoch: 0 } }
      socket.onmessage = event => {
        if (!current()) return
        try {
          if (typeof event.data !== 'string' || event.data.length > 4 * 1024 * 1024) throw new Error()
          const frame = remoteObject(JSON.parse(event.data))
          if (frame.sessionId !== undefined && frame.sessionId !== this.session.id || frame.epoch !== undefined && frame.epoch !== this.session.epoch) throw new Error()
          if (frame.type === 'state') {
            const session = parseRemoteSession(frame.session)
            if (session.id !== this.session.id || session.epoch !== this.session.epoch || session.deviceId !== this.session.deviceId || session.instanceId !== this.session.instanceId || session.executorMachineId !== this.session.executorMachineId || session.kind !== this.session.kind || JSON.stringify(session.target) !== JSON.stringify(this.session.target)) throw new Error()
            this.session = session; this.connected = true; this.connecting = false; this.emit({ type: 'state', session }); this.emit({ type: 'connection', connected: true, connecting: false })
          } else if (frame.type === 'output') {
            if (!Number.isSafeInteger(frame.sequence) || Number(frame.sequence) < 1) throw new Error()
            if (Number(frame.sequence) <= this.sequence) return
            if (this.sequence && Number(frame.sequence) !== this.sequence + 1) this.notice('部分输出已丢失，显示的是保留的输出。')
            const data = decodeRemoteBytes(frame.data); this.sequence = Number(frame.sequence); this.buffer.push({ data, sequence: this.sequence }); this.bufferedBytes += data.length
            while (this.bufferedBytes > 256 * 1024 || this.buffer.length > 2048) { this.bufferedBytes -= this.buffer.shift()!.data.length; this.bufferDropped = true }
            this.emit({ type: 'output', data, sequence: this.sequence })
          } else if (frame.type === 'gap') this.notice('较早的输出已超出保留范围。')
          else if (frame.type === 'error') { this.notice(typeof frame.message === 'string' ? frame.message.slice(0, 2048) : '远程连接失败，请重新读取状态。'); this.detach() }
          else if (frame.type === 'exit') {
            if (frame.exitCode !== undefined && (typeof frame.exitCode !== 'number' || !Number.isSafeInteger(frame.exitCode))) throw new Error()
            let status: RemoteSession['status'] = 'closed'
            if (this.session.status === 'failed' || this.session.status === 'lost') status = this.session.status
            else if (frame.exitCode !== undefined && frame.exitCode !== 0) status = 'failed'
            this.session = { ...this.session, status, ...(status === 'failed' && !this.session.error && frame.exitCode ? { error: `远程进程以退出码 ${frame.exitCode} 结束。` } : {}) }; this.emit({ type: 'state', session: this.session }); this.detach()
          }
          else throw new Error()
        } catch { this.notice('远程数据格式无效，连接视图已暂停。'); this.detach() }
      }
      socket.onerror = () => { if (current()) this.notice('连接视图中断。输入不会自动重发，可手动重新连接视图。') }
      socket.onclose = () => { if (current()) { this.connected = false; this.connecting = false; this.emit({ type: 'connection', connected: false, connecting: false }) } }
    } catch (caught) {
      if (!current()) return
      this.connected = false; this.connecting = false; this.emit({ type: 'connection', connected: false, connecting: false })
      if ((caught as { code?: unknown })?.code === 'SESSION_UNAVAILABLE') {
        try {
          const latest = await this.api.remoteSession(this.session.id, controller.signal)
          if (!current()) return
          if (!['active', 'connecting'].includes(latest.status)) {
            this.session = latest; this.emit({ type: 'state', session: latest })
            return
          }
        } catch { /* fall through to notice */ }
      }
      this.notice(caught instanceof Error ? caught.message : '无法连接远程视图。')
    }
  }
  detach() { this.generation++; this.request?.abort(); this.request = null; this.socket?.close(); this.socket = null; this.connected = false; this.connecting = false; this.emit({ type: 'connection', connected: false, connecting: false }) }
  private dispose() { this.detach(); for (const unsubscribe of this.unsubscribers) unsubscribe(); this.buffer = []; this.bufferedBytes = 0; this.release() }
}
