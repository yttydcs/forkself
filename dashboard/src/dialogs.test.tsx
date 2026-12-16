import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { ConnectionDialog, EnrollmentDialog, MachineDialog } from './dialogs'
import type { Harness, Machine } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }

function harness(overrides: Partial<Harness> = {}): Harness {
  return { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities, ...overrides }
}

function machine(id: string, overrides: Partial<Machine> = {}): Machine {
  return {
    id,
    name: id,
    os: 'windows',
    arch: 'amd64',
    version: '1',
    instanceId: id,
    capacity: 1,
    roots: [`C:\\${id}`],
    harnesses: [harness()],
    lastSeen: '2026-11-28T00:00:00Z',
    online: true,
    revoked: false,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value() {
      this.setAttribute('open', '')
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value() {
      this.removeAttribute('open')
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ConnectionDialog', () => {
  it('allows cancelling an existing connection without disconnecting or sending a request', () => {
    const close = vi.fn()
    const disconnect = vi.fn()
    const connect = vi.fn()
    render(
      <ConnectionDialog
        current={new PlatformApi('https://controller.example', 'synthetic-test-token')}
        close={close}
        onConnect={connect}
        onDisconnect={disconnect}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(close).toHaveBeenCalledTimes(1)
    expect(disconnect).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('requires confirmation before disconnecting and omits disconnect/env placeholder on login context', () => {
    const disconnect = vi.fn()
    const view = render(
      <ConnectionDialog
        current={new PlatformApi('https://controller.example', 'synthetic-test-token')}
        close={vi.fn()}
        onConnect={vi.fn()}
        onDisconnect={disconnect}
        hideAdminTokenPlaceholder
      />,
    )
    const tokenInput = screen.getByLabelText(/管理令牌/) as HTMLInputElement
    expect(tokenInput.placeholder).toBe('输入管理令牌')

    fireEvent.click(screen.getByRole('button', { name: '断开连接' }))
    const confirmDialog = screen.getByRole('dialog', { name: '断开直连连接？' })
    expect(disconnect).not.toHaveBeenCalled()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认断开' }))
    expect(disconnect).toHaveBeenCalledTimes(1)

    view.rerender(
      <ConnectionDialog
        current={null}
        close={vi.fn()}
        onConnect={vi.fn()}
        hideAdminTokenPlaceholder
      />,
    )
    expect(screen.queryByRole('button', { name: '断开连接' })).toBeNull()
  })
})

describe('EnrollmentDialog', () => {
  it('uses accessible OS tabs, keeps allowInsecureHTTP false by default with an HTTP hint, and copies snippets with toast feedback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const httpApi = new PlatformApi('http://127.0.0.1:24001')
    vi.spyOn(httpApi, 'enroll').mockResolvedValue({
      enrollmentToken: 'enroll-secret-token',
      expiresAt: '2026-12-01T00:00:00Z',
    })

    const view = render(<EnrollmentDialog api={httpApi} close={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/机器名称/), { target: { value: '测试节点' } })
    fireEvent.click(screen.getByRole('button', { name: '生成接入令牌' }))

    await screen.findByDisplayValue('enroll-secret-token')
    expect(document.querySelector('.enrollment-guide pre')?.textContent).toContain('"allowInsecureHTTP": false')
    expect(screen.getByText(/allowInsecureHTTP 设为 true/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '完成' }).className).toContain('button-primary')

    const windowsGuide = screen.getByRole('tabpanel').textContent
    expect(windowsGuide).toContain('$env:FORKSELF_NODE_CONFIG = "$HOME\\.forkself\\node.json"')
    expect(windowsGuide).toContain('$env:FORKSELF_NODE_STATE = "$HOME\\.forkself\\node-state.json"')
    expect(windowsGuide).toContain('$env:FORKSELF_ENROLLMENT_TOKEN = Read-Host')
    expect(windowsGuide).toContain('.\\forkself-node.exe')

    const linuxTab = screen.getByRole('tab', { name: 'Linux' })
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Windows' }), { key: 'ArrowRight' })
    expect(linuxTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').textContent).toContain('/home/you/projects')

    fireEvent.click(screen.getByRole('button', { name: '复制 Controller 地址' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:24001'))
    await screen.findByText('已复制 Controller 地址')

    fireEvent.click(screen.getByRole('button', { name: '复制 node.json 配置' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"allowInsecureHTTP": false')))
    await screen.findByText('已复制 node.json 配置')

    fireEvent.click(screen.getByRole('button', { name: '复制启动命令' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('./forkself-node')))
    const bash = writeText.mock.calls.at(-1)?.[0]
    expect(bash).toContain('export FORKSELF_NODE_CONFIG="$HOME/.forkself/node.json"')
    expect(bash).toContain('export FORKSELF_NODE_STATE="$HOME/.forkself/node-state.json"')
    expect(bash).toContain('export FORKSELF_ENROLLMENT_TOKEN')
    expect(bash).not.toContain('enroll-secret-token')
    await screen.findByText('已复制启动命令')

    view.unmount()

    const httpsApi = new PlatformApi('https://controller.example')
    vi.spyOn(httpsApi, 'enroll').mockResolvedValue({
      enrollmentToken: 'enroll-https-token',
      expiresAt: '2026-12-01T00:00:00Z',
    })
    render(<EnrollmentDialog api={httpsApi} close={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/机器名称/), { target: { value: '生产节点' } })
    fireEvent.click(screen.getByRole('button', { name: '生成接入令牌' }))
    await screen.findByDisplayValue('enroll-https-token')
    expect(document.querySelector('.enrollment-guide pre')?.textContent).toContain('"allowInsecureHTTP": false')
    expect(screen.queryByText(/allowInsecureHTTP 设为 true/)).toBeNull()
  })
})

describe('MachineDialog', () => {
  it('keeps unrecognized available-Harness diagnostics visible outside details', () => {
    const availableIssue = 'Provider authentication expired; sign in again.'
    render(
      <MachineDialog
        machine={machine('issue', { harnesses: [harness({ reason: availableIssue })] })}
        sessions={[]}
        close={vi.fn()}
        revoke={vi.fn()}
        busy={false}
      />,
    )
    expect(screen.getByText('Codex CLI')).toBeTruthy()
    expect(screen.getByText(availableIssue).closest('details')).toBeNull()
  })

  it('uses ConfirmDialog for machine revocation, retains modal error on failure, and resets state when machine changes', async () => {
    const gate = deferred<void>()
    const revoke = vi.fn().mockImplementationOnce(() => gate.promise).mockResolvedValueOnce(undefined)
    const close = vi.fn()

    const view = render(
      <MachineDialog
        machine={machine('m-one')}
        sessions={[]}
        close={close}
        revoke={revoke}
        busy={false}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '撤销机器访问' }))
    const confirmDialog = screen.getByRole('dialog', { name: '撤销机器「m-one」？' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认撤销机器' }))
    await waitFor(() => expect(within(confirmDialog).getByRole('button', { name: '正在撤销…' })).toBeTruthy())

    // Locked while busy
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: '撤销机器「m-one」？' })).toBeTruthy()

    await act(async () => {
      gate.reject(new Error('节点撤销失败'))
    })
    await within(confirmDialog).findByText('节点撤销失败')

    // Switching machine resets confirm dialog and error
    view.rerender(
      <MachineDialog
        machine={machine('m-two')}
        sessions={[]}
        close={close}
        revoke={revoke}
        busy={false}
      />,
    )
    expect(screen.queryByRole('dialog', { name: '撤销机器「m-one」？' })).toBeNull()
    expect(screen.queryByText('节点撤销失败')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '撤销机器访问' }))
    const nextConfirm = screen.getByRole('dialog', { name: '撤销机器「m-two」？' })
    fireEvent.click(within(nextConfirm).getByRole('button', { name: '确认撤销机器' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '撤销机器「m-two」？' })).toBeNull())
    await screen.findByText('已撤销机器「m-two」')
  })
})
