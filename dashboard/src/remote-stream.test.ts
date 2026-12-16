import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { RemoteSession } from './remote-contract'
import { decodeRemoteBytes, getRemoteStream } from './remote-stream'
import type { RemoteStreamEvent } from './remote-stream'

const session: RemoteSession = { id: 'remote-1', deviceId: 'nas', deviceName: 'NAS', kind: 'ssh', executorMachineId: 'node', instanceId: 'instance', epoch: 1, title: 'NAS', status: 'connecting', createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }
class Socket {
  static OPEN = 1
  static instances: Socket[] = []
  readyState = 0; bufferedAmount = 0; sent: string[] = []; failSend = false
  onopen: (() => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((event: { data: string }) => void) | null = null
  constructor(readonly url: string) { Socket.instances.push(this) }
  send(value: string) { if (this.failSend) throw new Error('lost'); this.sent.push(value) }
  close() { this.readyState = 3; this.onclose?.() }
  open() { this.readyState = 1; this.onopen?.() }
  frame(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
function setup(value = session) {
  const api = new PlatformApi('http://127.0.0.1:24002'), scope = { identity: 'owner:1', verified: true }, listeners = new Set<() => void>()
  vi.spyOn(api, 'identityKey', 'get').mockImplementation(() => scope.identity)
  vi.spyOn(api, 'accountVerified', 'get').mockImplementation(() => scope.verified)
  vi.spyOn(api, 'subscribeIdentity').mockImplementation(listener => { listeners.add(listener); return () => listeners.delete(listener) })
  vi.spyOn(api, 'subscribeAccountBoundary').mockImplementation(listener => { listeners.add(listener); return () => listeners.delete(listener) })
  const attach = vi.spyOn(api, 'attachRemoteSession').mockResolvedValue({ ticket: 'synthetic-single-use-ticket', epoch: 1, expiresAt: new Date(Date.now() + 25_000).toISOString() })
  const create = vi.spyOn(api, 'openRemoteSession'), close = vi.spyOn(api, 'closeRemoteSession')
  const stream = getRemoteStream(api, value)
  return { api, stream, scope, attach, create, close, change: () => { for (const listener of listeners) listener() } }
}
beforeEach(() => { vi.useFakeTimers(); Socket.instances = []; vi.stubGlobal('WebSocket', Socket) })
afterEach(() => { vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('independent remote stream lifecycle', () => {
  it('shares an attachment through duplicate/StrictMode views, sends the ticket only in the first frame, and never creates a process', async () => {
    const { api, stream, attach, create, close } = setup(), token = Symbol(), second = Symbol(), events: RemoteStreamEvent[] = []
    const store = vi.spyOn(Storage.prototype, 'setItem')
    const stop = stream.subscribe(token, event => events.push(event)); stop()
    const again = getRemoteStream(api, session); expect(again).toBe(stream)
    const stopAgain = again.subscribe(token, event => events.push(event)), stopSecond = again.subscribe(second, () => {})
    await flush(); expect(attach).toHaveBeenCalledOnce(); expect(Socket.instances).toHaveLength(1)
    const socket = Socket.instances[0]; expect(socket.url).not.toContain('ticket'); socket.open()
    expect(JSON.parse(socket.sent[0])).toEqual({ type: 'attach', ticket: 'synthetic-single-use-ticket' })
    stream.focus(token, true); stream.input(token, 'not active yet'); expect(socket.sent).toHaveLength(1)
    socket.frame({ type: 'state', session: { ...session, status: 'active' } })
    stream.input(token, 'echo hello\r'); stream.resize(token, 100, 30)
    expect(JSON.parse(socket.sent[1])).toEqual({ type: 'input', data: btoa('echo hello\r') })
    expect(JSON.parse(socket.sent[2])).toEqual({ type: 'resize', cols: 100, rows: 30 })
    stream.focus(second, true); stream.input(token, 'wrong view'); expect(socket.sent).toHaveLength(3)
    stream.input(second, 'x'); expect(socket.sent).toHaveLength(4)
    stopAgain(); await vi.advanceTimersByTimeAsync(0); expect(socket.readyState).toBe(Socket.OPEN)
    stopSecond(); await vi.advanceTimersByTimeAsync(0); expect(socket.readyState).toBe(3)
    expect(create).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled(); expect(store).not.toHaveBeenCalled()
  })
  it('rejects late tickets and old-account output/input while clearing the old display', async () => {
    const { stream, scope, attach, change } = setup(), token = Symbol(), events: RemoteStreamEvent[] = []
    let finish!: (value: { ticket: string; epoch: number; expiresAt: string }) => void
    attach.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const stop = stream.subscribe(token, event => events.push(event))
    scope.identity = 'other:2'; change()
    finish({ ticket: 'synthetic', epoch: 1, expiresAt: new Date(Date.now() + 20_000).toISOString() }); await flush()
    expect(Socket.instances).toHaveLength(0); expect(events.some(event => event.type === 'clear')).toBe(true)
    stream.input(token, 'x'); expect(attach).toHaveBeenCalledOnce(); stop()
  })
  it('bounds replay data, deduplicates sequence numbers and explicitly reports gaps', async () => {
    const { stream } = setup(), token = Symbol(), events: RemoteStreamEvent[] = [], later: RemoteStreamEvent[] = []
    const stop = stream.subscribe(token, event => events.push(event)); await flush(); const socket = Socket.instances[0]; socket.open(); socket.frame({ type: 'state', session: { ...session, status: 'active' } })
    for (let sequence = 1; sequence <= 12; sequence++) socket.frame({ type: 'output', sessionId: session.id, epoch: 1, sequence, data: btoa('x'.repeat(32_768)) })
    socket.frame({ type: 'output', sessionId: session.id, epoch: 1, sequence: 12, data: btoa('duplicate') })
    expect(events.filter(event => event.type === 'output')).toHaveLength(12)
    const stopLater = stream.subscribe(Symbol(), event => later.push(event))
    expect(later.filter(event => event.type === 'output').reduce((bytes, event) => bytes + (event.type === 'output' ? event.data.byteLength : 0), 0)).toBeLessThanOrEqual(256 * 1024)
    expect(later.some(event => event.type === 'notice' && event.message.includes('保留范围'))).toBe(true)
    socket.frame({ type: 'output', sessionId: session.id, epoch: 1, sequence: 14, data: btoa('gap') })
    expect(events.some(event => event.type === 'notice' && event.message.includes('丢失'))).toBe(true)
    stop(); stopLater()
  })
  it('stops mismatched epoch/target data and never automatically replays uncertain input', async () => {
    const { stream, attach } = setup(), token = Symbol(), events: RemoteStreamEvent[] = []
    const stop = stream.subscribe(token, event => events.push(event)); await flush(); const socket = Socket.instances[0]; socket.open(); socket.frame({ type: 'state', session: { ...session, status: 'active' } }); stream.focus(token, true)
    socket.failSend = true; stream.input(token, 'uncertain'); expect(socket.readyState).toBe(3); await vi.advanceTimersByTimeAsync(3000); expect(attach).toHaveBeenCalledOnce()
    expect(events.some(event => event.type === 'notice' && event.message.includes('不会自动重发'))).toBe(true)
    stop()
    const next = setup(), off = next.stream.subscribe(Symbol(), () => {}); await flush(); const foreign = Socket.instances.at(-1)!; foreign.open(); foreign.frame({ type: 'output', sessionId: 'another', epoch: 1, sequence: 1, data: btoa('foreign') }); expect(foreign.readyState).toBe(3); off()
  })
  it('attaches closed logs for bounded replay without allowing input/resize, while closed shells never attach', async () => {
    const logs = setup({ ...session, kind: 'kubernetes_logs', status: 'closed', target: { namespace: 'ns', podName: 'pod', podUid: 'uid', container: 'web' } }), token = Symbol(), events: RemoteStreamEvent[] = []
    const stop = logs.stream.subscribe(token, event => events.push(event)); await flush(); expect(logs.attach).toHaveBeenCalledOnce(); const socket = Socket.instances[0]; socket.open(); socket.frame({ type: 'state', session: { ...session, kind: 'kubernetes_logs', status: 'closed', target: { namespace: 'ns', podName: 'pod', podUid: 'uid', container: 'web' } } }); socket.frame({ type: 'output', sessionId: session.id, epoch: 1, sequence: 1, data: btoa('tail complete\n') }); logs.stream.focus(token, true); logs.stream.input(token, 'forbidden'); logs.stream.resize(token, 80, 24); expect(socket.sent).toHaveLength(1)
    socket.frame({ type: 'exit', sessionId: session.id, epoch: 1, exitCode: 0 }); expect(events.some(event => event.type === 'output')).toBe(true); expect(socket.readyState).toBe(3); stop()
    const shell = setup({ ...session, status: 'closed' }), off = shell.stream.subscribe(Symbol(), () => {}); await flush(); expect(shell.attach).not.toHaveBeenCalled(); off()
  })
  it('refuses malformed, empty and oversized terminal chunks', () => {
    for (const value of ['', 'not base64!', 'AAAA=', btoa('x'.repeat(32_769)), null]) expect(() => decodeRemoteBytes(value)).toThrow()
    expect(new TextDecoder().decode(decodeRemoteBytes(btoa('hello')))).toBe('hello')
  })
  it.each([{ status: 'failed' as const, code: 3, expected: 'failed' }, { status: 'lost' as const, code: 0, expected: 'lost' }, { status: 'active' as const, code: 3, expected: 'failed' }, { status: 'active' as const, code: 0, expected: 'closed' }])('preserves truthful terminal status after exit: %j', async ({ status, code, expected }) => {
    const { stream } = setup(), events: RemoteStreamEvent[] = [], stop = stream.subscribe(Symbol(), event => events.push(event))
    await flush(); const socket = Socket.instances[0]; socket.open(); socket.frame({ type: 'state', session: { ...session, status, ...(status === 'failed' ? { error: 'synthetic failure', errorCode: 'SYNTHETIC' } : {}) } }); socket.frame({ type: 'exit', sessionId: session.id, epoch: 1, exitCode: code })
    const final = events.filter(event => event.type === 'state').at(-1)
    expect(final?.type === 'state' ? final.session.status : null).toBe(expected)
    if (status === 'failed') expect(final?.type === 'state' ? final.session.error : null).toBe('synthetic failure')
    expect(socket.readyState).toBe(3); stop()
  })
  it('immediately syncs terminal session state without duplicate notice toast when attach hits SESSION_UNAVAILABLE', async () => {
    const { api, stream, attach } = setup(), events: RemoteStreamEvent[] = []
    const failed: RemoteSession = { ...session, status: 'failed', errorCode: 'SSH_UNREACHABLE', error: '无法连接到目标 SSH 主机。' }
    attach.mockRejectedValueOnce(new ApiError('此远程会话已结束或不可连接。', 409, 'SESSION_UNAVAILABLE'))
    const read = vi.spyOn(api, 'remoteSession').mockResolvedValueOnce(failed)
    const stop = stream.subscribe(Symbol(), event => events.push(event))
    await flush()
    expect(read).toHaveBeenCalledWith(session.id, expect.any(AbortSignal))
    expect(events.filter(event => event.type === 'notice')).toHaveLength(0)
    expect(events.filter(event => event.type === 'state').at(-1)).toEqual({ type: 'state', session: failed })
    stop()
  })
})
