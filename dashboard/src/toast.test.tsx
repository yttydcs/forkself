import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnsureToastProvider, ToastProvider, useToast } from './toast'
import { Modal } from './ui'

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) { this.setAttribute('open', '') },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) { this.removeAttribute('open') },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function Trigger({ onAction }: { onAction?: () => void }) {
  const toast = useToast()
  return (
    <div>
      <button type="button" onClick={() => toast.success('配置已保存')}>发成功</button>
      <button type="button" onClick={() => toast.error('网络请求失败')}>发错误</button>
      <button type="button" onClick={() => toast.warning('连接超时', { action: { label: '重试', onClick: () => onAction?.() } })}>发警告</button>
      <button type="button" onClick={() => toast.info('已更新')}>发信息</button>
    </div>
  )
}

describe('ToastProvider', () => {
  it('stacks notifications in a bottom-right viewport, deduplicates identical items, and auto-dismisses', () => {
    render(<ToastProvider><Trigger /></ToastProvider>)

    fireEvent.click(screen.getByRole('button', { name: '发成功' }))
    fireEvent.click(screen.getByRole('button', { name: '发成功' }))
    fireEvent.click(screen.getByRole('button', { name: '发错误' }))

    expect(screen.getAllByText('配置已保存')).toHaveLength(1)
    expect(screen.getByRole('status').textContent).toContain('配置已保存')
    expect(screen.getByRole('alert').textContent).toContain('网络请求失败')

    act(() => { vi.advanceTimersByTime(4000) })
    expect(screen.queryByText('配置已保存')).toBeNull()
    expect(screen.getByText('网络请求失败')).toBeTruthy()

    act(() => { vi.advanceTimersByTime(2500) })
    expect(screen.queryByText('网络请求失败')).toBeNull()
  })

  it('pauses auto-dismiss on mouse hover and supports action buttons', () => {
    const retry = vi.fn()
    render(<ToastProvider><Trigger onAction={retry} /></ToastProvider>)

    fireEvent.click(screen.getByRole('button', { name: '发警告' }))
    const item = screen.getByRole('status')
    act(() => { vi.advanceTimersByTime(3000) })
    fireEvent.mouseEnter(item)
    act(() => { vi.advanceTimersByTime(10000) })
    expect(screen.getByText('连接超时')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(retry).toHaveBeenCalledOnce()
    expect(screen.queryByText('连接超时')).toBeNull()
  })

  it('portals into the topmost open native dialog and clears on resetKey change', async () => {
    function Harness({ resetKey }: { resetKey: string }) {
      const [open, setOpen] = useState(false)
      return (
        <ToastProvider resetKey={resetKey}>
          <button type="button" onClick={() => setOpen(true)}>打开弹窗</button>
          {open ? (
            <Modal title="示例弹窗" close={() => setOpen(false)}>
              <Trigger />
            </Modal>
          ) : null}
        </ToastProvider>
      )
    }

    const view = render(<Harness resetKey="user-a" />)
    fireEvent.click(screen.getByRole('button', { name: '打开弹窗' }))
    const dialog = screen.getByRole('dialog', { name: '示例弹窗' })
    fireEvent.click(screen.getByRole('button', { name: '发成功' }))

    const viewport = document.querySelector('.toast-viewport')
    expect(viewport).not.toBeNull()
    expect(viewport?.parentElement).toBe(dialog)

    view.rerender(<Harness resetKey="user-b" />)
    expect(screen.queryByText('配置已保存')).toBeNull()
  })

  it('EnsureToastProvider creates a single fallback provider when mounted standalone', () => {
    render(<EnsureToastProvider><Trigger /></EnsureToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: '发信息' }))
    expect(screen.getByText('已更新')).toBeTruthy()
    expect(document.querySelectorAll('.toast-viewport')).toHaveLength(1)
  })

  it('preserves existing focus when appearing and dismissing, supports manual close, and validates duration', () => {
    function EdgeTrigger() {
      const toast = useToast()
      return (
        <div>
          <input aria-label="正在编辑" />
          <button type="button" onClick={() => toast.success('保存成功')}>触发</button>
          <button type="button" onClick={() => {
            expect(() => toast.success('无效时长', { duration: -1 })).toThrow(RangeError)
            expect(() => toast.success('无效时长', { duration: Number.NaN })).toThrow(RangeError)
          }}>校验时长</button>
        </div>
      )
    }

    render(<ToastProvider><EdgeTrigger /></ToastProvider>)
    const input = screen.getByRole('textbox', { name: '正在编辑' })
    input.focus()
    expect(document.activeElement).toBe(input)

    fireEvent.click(screen.getByRole('button', { name: '触发' }))
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.getAttribute('aria-atomic')).toBe('true')
    expect(document.activeElement).toBe(input)

    fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))
    expect(screen.queryByRole('status')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '校验时长' }))
  })

  it('survives closing a Modal at the same time a toast is pushed by re-portaling to document.body', () => {
    function ClosingModalHarness() {
      const toast = useToast()
      const [open, setOpen] = useState(true)
      return open ? (
        <Modal title="保存弹窗" close={() => setOpen(false)}>
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              toast.success('弹窗保存完成')
            }}
          >
            保存并关闭
          </button>
        </Modal>
      ) : null
    }

    render(<ToastProvider><ClosingModalHarness /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: '保存并关闭' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    const viewport = document.querySelector('.toast-viewport')
    expect(viewport?.parentElement).toBe(document.body)
    expect(screen.getByText('弹窗保存完成')).toBeTruthy()
  })
})
