import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChoicePicker } from './choice-picker'
import type { ChoiceOption } from './choice-picker'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function rectangle(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON() {},
  }
}

function mockPickerBounds(anchor: DOMRect, popup: DOMRect, optionRect?: (el: HTMLElement) => DOMRect) {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('choice-picker-trigger')) return anchor
    if (this.classList.contains('choice-picker-popover')) return popup
    if (optionRect && this.getAttribute('role') === 'option') return optionRect(this)
    return rectangle(0, 0, 0, 0)
  })
}

const sampleOptions: ChoiceOption[] = [
  { value: 'alpha', label: 'Alpha 环境', description: '开发节点' },
  { value: 'beta', label: 'Beta 环境', disabled: true, description: '维护中' },
  { value: 'gamma', label: 'Gamma 环境', description: '生产节点' },
  { value: 'delta', label: 'Delta 环境' },
]

describe('ChoicePicker', () => {
  it('renders a quiet accessible trigger without native select, preserving unresolved/empty states', () => {
    const onChange = vi.fn()
    const { container, rerender } = render(
      <ChoicePicker label="运行环境" value="" options={sampleOptions} onChange={onChange} placeholder="选择环境" compact />,
    )

    expect(container.querySelector('select')).toBeNull()
    expect(container.querySelectorAll('input')).toHaveLength(0)

    const trigger = screen.getByRole('button', { name: '运行环境 选择环境' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.dataset.placeholder).toBe('true')
    expect(trigger.dataset.unresolved).toBeUndefined()
    expect(container.firstElementChild?.className).toContain('choice-picker-compact')
    expect(onChange).not.toHaveBeenCalled()

    rerender(
      <ChoicePicker label="运行环境" value="missing-id" options={sampleOptions} onChange={onChange} placeholder="未找到环境" />,
    )
    const unresolvedTrigger = screen.getByRole('button', { name: '运行环境 未找到环境' })
    expect(unresolvedTrigger.dataset.placeholder).toBe('true')
    expect(unresolvedTrigger.dataset.unresolved).toBe('true')
    expect(onChange).not.toHaveBeenCalled()

    rerender(<ChoicePicker label="运行环境" value="gamma" options={sampleOptions} onChange={onChange} />)
    const resolvedTrigger = screen.getByRole('button', { name: '运行环境 Gamma 环境' })
    expect(resolvedTrigger.dataset.placeholder).toBeUndefined()
    expect(resolvedTrigger.dataset.unresolved).toBeUndefined()
  })

  it('supports keyboard opening, disabled-skipping Arrow/Home/End navigation, long-list visibility, and selection', () => {
    const onChange = vi.fn()
    const longOptions: ChoiceOption[] = Array.from({ length: 12 }, (_, index) => ({
      value: `item-${index}`,
      label: `选项 ${index}`,
      disabled: index === 1 || index === 9,
    }))

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('choice-picker-trigger')) return rectangle(20, 20, 180, 40)
      if (this.classList.contains('choice-picker-popover')) return rectangle(0, 0, 220, 180)
      if (this.getAttribute('role') === 'listbox') return rectangle(0, 0, 220, 120)
      if (this.getAttribute('role') === 'option') {
        const match = this.id.match(/-opt-(\d+)$/)
        const idx = match ? Number(match[1]) : 0
        return rectangle(0, idx * 40, 220, 40)
      }
      return rectangle(0, 0, 0, 0)
    })

    render(<ChoicePicker label="目标" value="item-8" options={longOptions} onChange={onChange} />)
    const trigger = screen.getByRole('button', { name: '目标 选项 8' })
    trigger.focus()

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const listbox = screen.getByRole('listbox', { name: '目标' })
    const options = screen.getAllByRole('option')
    expect(document.activeElement).toBe(options[8])
    expect(options[8].getAttribute('aria-selected')).toBe('true')
    expect(listbox.scrollTop).toBeGreaterThan(0)

    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(options[10])

    fireEvent.keyDown(listbox, { key: 'Home' })
    expect(document.activeElement).toBe(options[0])

    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(options[2])

    fireEvent.keyDown(listbox, { key: 'End' })
    expect(document.activeElement).toBe(options[11])

    fireEvent.keyDown(listbox, { key: ' ' })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('item-11')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('handles disabled picker state and enabled picker with all-disabled or empty options truthfully', () => {
    const onChange = vi.fn()
    const allDisabled: ChoiceOption[] = [
      { value: 'a', label: 'A', disabled: true },
      { value: 'b', label: 'B', disabled: true },
    ]
    const { rerender } = render(<ChoicePicker label="模型" value="" options={allDisabled} onChange={onChange} />)

    const trigger = screen.getByRole('button', { name: '模型 请选择' })
    fireEvent.click(trigger)
    const opts = screen.getAllByRole('option')
    expect(opts[0].getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(opts[0])
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()

    rerender(<ChoicePicker label="模型" value="" options={allDisabled} onChange={onChange} disabled />)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(trigger)
    expect(screen.queryByRole('listbox')).toBeNull()

    rerender(<ChoicePicker label="模型" value="" options={[]} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: '模型 暂无可选项' }))
    expect(screen.getByRole('status').textContent).toBe('暂无可选项')
  })

  it('implements searchable combobox semantics, spaces in queries, empty vs no-match states, and IME-safe composition', () => {
    const onChange = vi.fn()
    const models: ChoiceOption[] = [
      { value: 'gpt-5', label: 'GPT 5', description: 'Reasoning model' },
      { value: 'claude-4', label: 'Claude 4 Sonnet', description: 'Fast coding' },
      { value: 'gemini-3', label: 'Gemini 3 Pro', description: 'Multimodal' },
    ]

    render(<ChoicePicker label="模型" value="claude-4" options={models} onChange={onChange} searchable />)
    const trigger = screen.getByRole('button', { name: '模型 Claude 4 Sonnet' })
    fireEvent.click(trigger)

    const combobox = screen.getByRole('combobox', { name: '搜索 模型' })
    expect(combobox.getAttribute('placeholder')).toBe('搜索…')
    expect(document.activeElement).toBe(combobox)
    expect(combobox.getAttribute('aria-autocomplete')).toBe('list')
    const initialOptions = screen.getAllByRole('option')
    expect(combobox.getAttribute('aria-activedescendant')).toBe(initialOptions[1].id)

    fireEvent.change(combobox, { target: { value: 'claude 4' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(combobox, { key: ' ' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeTruthy()

    fireEvent.change(combobox, { target: { value: 'nonexistent' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByRole('status').textContent).toBe('无匹配选项')
    expect(combobox.getAttribute('aria-activedescendant')).toBeNull()

    fireEvent.compositionStart(combobox)
    fireEvent.change(combobox, { target: { value: 'pro' } })
    expect(screen.getByRole('status').textContent).toBe('无匹配选项')
    fireEvent.keyDown(combobox, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(combobox, { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(screen.getByRole('listbox')).toBeTruthy()

    fireEvent.compositionEnd(combobox, { target: { value: 'gemini 3' } })
    const filtered = screen.getAllByRole('option')
    expect(filtered).toHaveLength(1)
    expect(combobox.getAttribute('aria-activedescendant')).toBe(filtered[0].id)

    fireEvent.keyDown(combobox, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('gemini-3')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('prevents selecting stale removed or disabled options on async updates and avoids stale onChange callbacks', () => {
    const firstOnChange = vi.fn()
    const secondOnChange = vi.fn()
    const initial: ChoiceOption[] = [
      { value: 'one', label: '节点 A' },
      { value: 'two', label: '节点 B' },
      { value: 'three', label: '节点 C' },
    ]
    const { rerender } = render(<ChoicePicker label="节点" value="" options={initial} onChange={firstOnChange} />)

    fireEvent.click(screen.getByRole('button', { name: '节点 请选择' }))
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getAllByRole('option')[1])

    const updated: ChoiceOption[] = [
      { value: 'one', label: '节点 A' },
      { value: 'two', label: '节点 B', disabled: true },
      { value: 'three', label: '节点 C' },
    ]
    rerender(<ChoicePicker label="节点" value="" options={updated} onChange={secondOnChange} />)

    const optsAfterDisable = screen.getAllByRole('option')
    expect(document.activeElement).toBe(optsAfterDisable[0])
    fireEvent.click(optsAfterDisable[1])
    expect(firstOnChange).not.toHaveBeenCalled()
    expect(secondOnChange).not.toHaveBeenCalled()

    rerender(<ChoicePicker label="节点" value="" options={[{ value: 'three', label: '节点 C' }]} onChange={secondOnChange} />)
    const remaining = screen.getAllByRole('option')
    expect(remaining).toHaveLength(1)
    expect(document.activeElement).toBe(remaining[0])
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' })
    expect(firstOnChange).not.toHaveBeenCalled()
    expect(secondOnChange).toHaveBeenCalledTimes(1)
    expect(secondOnChange).toHaveBeenCalledWith('three')
  })

  it('supports independent accessible footerAction button with proper Tab order and close-before-select focus behavior', async () => {
    const onChange = vi.fn()
    function FooterHarness() {
      const [modalOpen, setModalOpen] = useState(false)
      return (
        <div>
          <ChoicePicker
            label="工作机"
            value="m1"
            options={[{ value: 'm1', label: 'Mac Studio' }]}
            onChange={onChange}
            footerAction={{ label: '添加工作机...', onSelect: () => setModalOpen(true) }}
          />
          {modalOpen ? (
            <div role="dialog" aria-label="添加工作机">
              <button type="button">关闭</button>
            </div>
          ) : null}
        </div>
      )
    }

    let openerAtAction: Element | null = null
    const onSelectSpy = vi.fn(() => {
      openerAtAction = document.activeElement
    })
    const { rerender } = render(
      <ChoicePicker
        label="工作机"
        value="m1"
        options={[{ value: 'm1', label: 'Mac Studio' }]}
        onChange={onChange}
        footerAction={{ label: '添加工作机...', onSelect: onSelectSpy }}
      />,
    )

    const trigger = screen.getByRole('button', { name: '工作机 Mac Studio' })
    fireEvent.click(trigger)

    const listbox = screen.getByRole('listbox')
    const footerBtn = screen.getByRole('button', { name: '添加工作机...' })
    expect(listbox.contains(footerBtn)).toBe(false)
    expect(footerBtn.getAttribute('role')).toBeNull()

    const tabForward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    fireEvent(screen.getAllByRole('option')[0], tabForward)
    expect(tabForward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(footerBtn)

    const tabBack = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    fireEvent(footerBtn, tabBack)
    expect(tabBack.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(screen.getAllByRole('option')[0])

    fireEvent(screen.getAllByRole('option')[0], new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(footerBtn)

    const tabOut = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    fireEvent(footerBtn, tabOut)
    expect(tabOut.defaultPrevented).toBe(false)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('button', { name: '添加工作机...' }), { key: 'Enter' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onSelectSpy).toHaveBeenCalledTimes(1)
    expect(openerAtAction).toBe(trigger)
    expect(onChange).not.toHaveBeenCalled()

    rerender(<FooterHarness />)
    fireEvent.click(screen.getByRole('button', { name: '工作机 Mac Studio' }))
    fireEvent.click(screen.getByRole('button', { name: '添加工作机...' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: '添加工作机' })).toBeTruthy())
  })

  it('closes on Escape (restoring focus), allows native Tab exit without footer, and closes on outside click without stealing focus', () => {
    const parentKeyDown = vi.fn()
    render(
      <div onKeyDown={parentKeyDown}>
        <button type="button">前按钮</button>
        <ChoicePicker label="分支" value="alpha" options={sampleOptions} onChange={vi.fn()} />
        <input aria-label="外部输入框" />
      </div>,
    )

    const trigger = screen.getByRole('button', { name: '分支 Alpha 环境' })
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(parentKeyDown).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    fireEvent(screen.getAllByRole('option')[0], tabEvent)
    expect(tabEvent.defaultPrevented).toBe(false)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)
    const externalInput = screen.getByLabelText('外部输入框')
    externalInput.focus()
    fireEvent.pointerDown(externalInput)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(externalInput)
  })

  it('portals outside overflow clipping and into modal dialog, respects align/preferredSide, clamps 375px viewports, handles scroll/resize, and cleans up ResizeObserver', () => {
    const disconnect = vi.fn()
    const observe = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe
        disconnect = disconnect
      },
    )

    vi.stubGlobal('innerWidth', 375)
    vi.stubGlobal('innerHeight', 667)
    mockPickerBounds(rectangle(240, 610, 120, 40), rectangle(0, 0, 220, 160))

    const view = render(
      <>
        <div data-testid="scroll-parent" style={{ overflow: 'hidden' }}>
          <ChoicePicker
            label="模型"
            value="alpha"
            options={sampleOptions}
            onChange={vi.fn()}
            align="end"
            preferredSide="above"
            compact
          />
        </div>
        <div data-testid="unrelated-pane" />
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: '模型 Alpha 环境' }))
    const listbox = screen.getByRole('listbox')
    const popover = listbox.closest('.choice-picker-popover') as HTMLElement
    expect(popover.parentElement).toBe(document.body)
    expect(view.getByTestId('scroll-parent').contains(popover)).toBe(false)
    expect(popover.style.position).toBe('fixed')
    expect(popover.dataset.placement).toBe('above')
    expect(popover.dataset.align).toBe('end')
    expect(popover.style.left).toBe('140px')
    expect(popover.style.top).toBe('446px')
    expect(popover.style.maxWidth).toBe('359px')
    expect(observe).toHaveBeenCalledTimes(1)

    fireEvent.scroll(listbox)
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.scroll(view.getByTestId('unrelated-pane'))
    expect(screen.getByRole('listbox')).toBeTruthy()

    mockPickerBounds(rectangle(240, -60, 120, 40), rectangle(0, 0, 220, 160))
    fireEvent.scroll(view.getByTestId('scroll-parent'))
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(disconnect).toHaveBeenCalledTimes(1)

    mockPickerBounds(rectangle(20, 16, 120, 40), rectangle(0, 0, 220, 160))
    fireEvent.click(screen.getByRole('button', { name: '模型 Alpha 环境' }))
    const flippedPopover = screen.getByRole('listbox').closest('.choice-picker-popover') as HTMLElement
    expect(flippedPopover.dataset.placement).toBe('below')

    fireEvent.resize(window)
    expect(screen.getByRole('listbox')).toBeTruthy()
    view.unmount()
    expect(disconnect).toHaveBeenCalledTimes(2)

    mockPickerBounds(rectangle(40, 80, 200, 40), rectangle(0, 0, 240, 160))
    render(
      <dialog open aria-label="新建对话">
        <div style={{ overflow: 'hidden' }}>
          <ChoicePicker label="项目" value="alpha" options={sampleOptions} onChange={vi.fn()} />
        </div>
      </dialog>,
    )
    fireEvent.click(screen.getByRole('button', { name: '项目 Alpha 环境' }))
    const dialogPopover = screen.getByRole('listbox').closest('.choice-picker-popover') as HTMLElement
    expect(dialogPopover.parentElement).toBe(screen.getByRole('dialog'))
  })

  it('closes on aibuilder:account-suspended without restoring focus', () => {
    render(
      <div>
        <ChoicePicker label="环境" value="alpha" options={sampleOptions} onChange={vi.fn()} />
        <input aria-label="其他输入" />
      </div>,
    )
    const trigger = screen.getByRole('button', { name: '环境 Alpha 环境' })
    fireEvent.click(trigger)
    expect(screen.getByRole('listbox')).toBeTruthy()
    const other = screen.getByLabelText('其他输入')
    other.focus()
    fireEvent(window, new Event('aibuilder:account-suspended'))
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(other)
  })
})
