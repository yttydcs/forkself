import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog, DiscardConfirmDialog } from './ui'

beforeEach(() => {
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
  vi.restoreAllMocks()
})

describe('ConfirmDialog & DiscardConfirmDialog', () => {
  it('locks close while busy and renders inline error inside the modal', () => {
    const cancel = vi.fn()
    const confirm = vi.fn()
    const view = render(
      <ConfirmDialog
        title="确认删除条目？"
        description="删除后无法恢复。"
        confirmLabel="确认删除"
        busy
        busyLabel="正在删除…"
        error="删除失败：服务暂不可用"
        onCancel={cancel}
        onConfirm={confirm}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: '确认删除条目？' })
    expect(screen.getByRole('alert').textContent).toContain('删除失败：服务暂不可用')
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '正在删除…' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '关闭窗口' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(cancel).not.toHaveBeenCalled()

    view.rerender(
      <ConfirmDialog
        title="确认删除条目？"
        description="删除后无法恢复。"
        confirmLabel="确认删除"
        busy={false}
        onCancel={cancel}
        onConfirm={confirm}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    expect(confirm).toHaveBeenCalledOnce()
  })

  it('uses consistent positive discard wording in DiscardConfirmDialog', () => {
    const cancel = vi.fn()
    const confirm = vi.fn()
    render(<DiscardConfirmDialog onCancel={cancel} onConfirm={confirm} />)

    expect(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(cancel).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
    expect(confirm).toHaveBeenCalledOnce()
  })
})
