import { act, fireEvent, render, screen } from '@testing-library/react'
import { createRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { CheckboxControl, FieldHelpTooltip, FormField, SwitchControl } from './form-controls'

function ToggleExample({ kind }: { kind: 'checkbox' | 'switch' }) {
  const [checked, setChecked] = useState(false)
  const Control = kind === 'checkbox' ? CheckboxControl : SwitchControl
  return <Control checked={checked} onChange={event => setChecked(event.currentTarget.checked)}>自动同步</Control>
}

describe('FormField', () => {
  it('associates an explicit label, shows field hint via a help tooltip beside the label, and keeps hintId bound', async () => {
    const { container } = render(<FormField label="配置名称" htmlFor="resource-name" hint="用于区分保存的配置" hintId="resource-name-hint">
      <input id="resource-name" aria-describedby="resource-name-hint" />
    </FormField>)
    const input = screen.getByLabelText('配置名称')
    expect(input.tagName).toBe('INPUT')
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('用于区分保存的配置')
    expect(input.closest('label')).toBeNull()
    expect(container.querySelector('.form-field-hint')).toBeNull()

    const helpButton = screen.getByRole('button', { name: '查看说明' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseEnter(helpButton.parentElement!)
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toBe('用于区分保存的配置')
    fireEvent.keyDown(helpButton, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('supports a field without redundant labels or hints for already named controls', () => {
    const { container } = render(<FormField><input aria-label="已命名的字段" /></FormField>)
    expect(screen.getByRole('textbox', { name: '已命名的字段' })).not.toBeNull()
    expect(container.querySelector('.form-field-label')).toBeNull()
    expect(container.querySelector('.form-field-hint')).toBeNull()
  })

  it('exports FieldHelpTooltip with a customizable accessible label', async () => {
    render(<FieldHelpTooltip content="区块帮助说明" label="查看代码仓库说明" />)
    const trigger = screen.getByRole('button', { name: '查看代码仓库说明' })
    fireEvent.click(trigger)
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toBe('区块帮助说明')
  })
})

describe.each(['checkbox', 'switch'] as const)('%s control', kind => {
  it('retains native checkbox activation and a visible clickable label in controlled usage', () => {
    render(<ToggleExample kind={kind} />)
    const input = screen.getByRole(kind, { name: '自动同步' }) as HTMLInputElement
    expect(input.type).toBe('checkbox')
    expect(input.checked).toBe(false)
    fireEvent.click(screen.getByText('自动同步'))
    expect(input.checked).toBe(true)
    act(() => input.click())
    expect(input.checked).toBe(false)
  })

  it('preserves native Space handling and forwards keyboard events without suppressing defaults', () => {
    const onKeyDown = vi.fn()
    const Control = kind === 'checkbox' ? CheckboxControl : SwitchControl
    render(<Control aria-label="键盘开关" onKeyDown={onKeyDown} />)
    const input = screen.getByRole(kind, { name: '键盘开关' })
    input.focus()
    const space = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    act(() => { input.dispatchEvent(space) })
    expect(onKeyDown).toHaveBeenCalledOnce()
    expect(space.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(input)
  })

  it('keeps disabled native inputs inactive and outside programmatic focus', () => {
    const onChange = vi.fn()
    const Control = kind === 'checkbox' ? CheckboxControl : SwitchControl
    render(<Control checked disabled onChange={onChange}>不可修改</Control>)
    const input = screen.getByRole(kind, { name: '不可修改' }) as HTMLInputElement
    act(() => input.click())
    input.focus()
    expect(input.disabled).toBe(true)
    expect(input.checked).toBe(true)
    expect(document.activeElement).not.toBe(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('inherits disabled fieldset semantics without requiring its own disabled prop', () => {
    const onChange = vi.fn()
    const Control = kind === 'checkbox' ? CheckboxControl : SwitchControl
    render(<fieldset disabled><Control defaultChecked onChange={onChange}>继承停用</Control></fieldset>)
    const input = screen.getByRole(kind, { name: '继承停用' }) as HTMLInputElement
    expect(input.disabled).toBe(false)
    expect(input.matches(':disabled')).toBe(true)
    act(() => input.click())
    expect(input.checked).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('forwards input refs, form attributes and descriptions without adding a hidden substitute input', () => {
    const ref = createRef<HTMLInputElement>()
    const Control = kind === 'checkbox' ? CheckboxControl : SwitchControl
    const { container } = render(<Control ref={ref} aria-label="同步目标" aria-describedby="target-hint" name="target" value="codex" defaultChecked required />)
    const input = screen.getByRole(kind, { name: '同步目标' }) as HTMLInputElement
    expect(ref.current).toBe(input)
    expect(input.checked).toBe(true)
    expect(input.required).toBe(true)
    expect(input.name).toBe('target')
    expect(input.value).toBe('codex')
    expect(input.getAttribute('aria-describedby')).toBe('target-hint')
    expect(container.querySelectorAll('input')).toHaveLength(1)
  })
})
