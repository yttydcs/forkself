import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { QuestionDialog } from './question-dialog'

const questions = [
  { question: '在哪个环境测试？', options: ['(Recommended) SIT', 'UAT'], multiple: false },
  { question: '测试范围？', options: ['导航栏', '搜索'], multiple: true },
]
function button(name: string) {
  return screen.getByRole('button', { name }) as HTMLButtonElement
}

describe('QuestionDialog', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
  })

  it('does not assume the recommendation, keeps answers across steps and submits all answers once', async () => {
    const onClose = vi.fn()
    const onSubmit = vi.fn().mockResolvedValue(true)
    render(<QuestionDialog questions={questions} onClose={onClose} onSubmit={onSubmit} />)
    expect(screen.getByRole('dialog', { name: '问题 1 / 2' })).toBeTruthy()
    expect(screen.queryByRole('radio', { checked: true })).toBeNull()
    expect(button('下一题').disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /SIT.*推荐/ }))
    fireEvent.click(button('下一题'))
    expect(button('提交回答').disabled).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: '导航栏' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '搜索' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '导航栏' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  还有首页  ' } })
    fireEvent.click(button('上一题'))
    expect(screen.getByRole('radio', { checked: true, name: /SIT/ })).toBeTruthy()
    fireEvent.click(button('下一题'))
    expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(2)
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(button('提交回答'))
    expect(button('提交中…').disabled).toBe(true)
    expect(button('关闭窗口').disabled).toBe(true)
    fireEvent.click(button('提交中…'))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith([['(Recommended) SIT'], ['导航栏', '搜索', '还有首页']])
  })

  it('keeps custom replies exclusive in single-choice questions and permits retry after failure', async () => {
    const onClose = vi.fn()
    const onSubmit = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('未连接')).mockResolvedValue(true)
    render(<QuestionDialog questions={questions.slice(0, 1)} onClose={onClose} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('radio', { name: 'UAT' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '仅在本地测试' } })
    expect(screen.queryByRole('radio', { checked: true })).toBeNull()
    fireEvent.click(button('提交回答'))
    expect((await screen.findByRole('alert')).textContent).toContain('提交失败')
    expect(onSubmit).toHaveBeenLastCalledWith([['仅在本地测试']])
    expect(screen.getByDisplayValue('仅在本地测试')).toBeTruthy()
    fireEvent.click(button('提交回答'))
    expect(await screen.findByText('未连接')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: 'UAT' }))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(button('提交回答'))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onSubmit).toHaveBeenLastCalledWith([['UAT']])
  })

  it('accepts free-text questions and closes without replying', () => {
    const onClose = vi.fn()
    const onSubmit = vi.fn()
    render(<QuestionDialog questions={[{ question: '其他要求？', multiple: false, options: [] }]} onClose={onClose} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  ' } })
    expect(button('提交回答').disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '只读操作' } })
    expect(button('提交回答').disabled).toBe(false)
    fireEvent.click(button('关闭窗口'))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
