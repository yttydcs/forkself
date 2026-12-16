import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import type { RemoteSession } from './remote-contract'
import type { RemoteStreamEvent } from './remote-stream'
import RemoteTerminal from './remote-terminal'

const mock = vi.hoisted(() => ({ fit: vi.fn(), resize: vi.fn(), focus: vi.fn(), terminalFocus: vi.fn(), input: vi.fn(), event: undefined as undefined | ((event: RemoteStreamEvent) => void), data: undefined as undefined | ((text: string) => void), observe: undefined as undefined | (() => void) }))
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 24; element?: HTMLElement; options = { disableStdin: false }
  parser = { registerOscHandler: () => ({ dispose() {} }) }
  loadAddon() {}
  open(host: HTMLElement) { this.element = host; host.tabIndex = 0 }
  onData(callback: (text: string) => void) { mock.data = callback; return { dispose() {} } }
  focus() { mock.terminalFocus(); this.element?.focus() }
  write() {}
  reset() {}
  dispose() {}
} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = mock.fit } }))
vi.mock('./remote-stream', () => ({ getRemoteStream: () => ({ subscribe: (_token: symbol, callback: (event: RemoteStreamEvent) => void) => { mock.event = callback; return () => {} }, resize: mock.resize, focus: mock.focus, input: mock.input }) }))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('local terminal geometry and focused transport ownership', () => {
  it('fits a visible inactive split locally while reserving remote resize and input for the active pane, and refocuses xterm on activation', () => {
    let width = 400
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { mock.observe = callback } observe() {} disconnect() {} })
    const session: RemoteSession = { id: 'remote', deviceId: 'nas', deviceName: 'NAS', kind: 'ssh', title: 'NAS', executorMachineId: 'node', instanceId: 'instance', epoch: 1, status: 'active', createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }
    const props = { api: new PlatformApi(), session, onState: vi.fn(), onNotice: vi.fn(), onConnection: vi.fn() }
    const view = render(<RemoteTerminal {...props} active={false} />)
    expect(mock.fit).toHaveBeenCalled(); expect(mock.resize).not.toHaveBeenCalled(); expect(mock.terminalFocus).not.toHaveBeenCalled()
    mock.fit.mockClear()
    act(() => { mock.observe?.(); mock.event?.({ type: 'state', session }); screen.getByLabelText('NAS 终端').focus(); mock.data?.('inactive') })
    expect(mock.fit).toHaveBeenCalledTimes(2); expect(mock.resize).not.toHaveBeenCalled(); expect(mock.input).not.toHaveBeenCalled()
    document.body.focus()
    view.rerender(<RemoteTerminal {...props} active />)
    expect(mock.resize).toHaveBeenCalledOnce()
    expect(mock.terminalFocus).toHaveBeenCalledOnce()
    act(() => mock.data?.('active')); expect(mock.input).toHaveBeenCalledWith(expect.any(Symbol), 'active')
    mock.fit.mockClear(); mock.resize.mockClear(); width = 0
    act(() => { mock.observe?.(); mock.event?.({ type: 'state', session }) })
    expect(mock.fit).not.toHaveBeenCalled(); expect(mock.resize).not.toHaveBeenCalled()
  })
})
