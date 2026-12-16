import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Composer } from './composer'
import type { InspectResult, NativeConfigOption } from './types'
const option: NativeConfigOption = { id: 'thought_level', name: '原生思考', category: 'thought_level', type: 'select', currentValue: 'native-default', options: [{ value: 'native-default', name: 'Native default' }, { value: 'vendor-deep-mode', name: 'Native deep' }] }
const catalog: InspectResult = { kind: 'catalog', capabilities: { models: true, modelSelection: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false }, catalog: { state: 'ready', modelId: 'model-a' }, configOptions: [option, { ...option, id: 'model', name: '保留模型设置', category: 'model' }], models: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }] }
function setup() {
  const submit = vi.fn()
  const props = { value: 'Synthetic prompt', onChange: vi.fn(), onSubmit: submit, placeholder: 'Message', canSend: true, modelSelection: true, selectedModelId: 'model-a', onModelChange: vi.fn(), models: catalog.models!, catalog, contextKey: 'machine/harness/cwd/project', sessionConfig: true }
  const view = render(<Composer {...props} />)
  return { ...view, props, submit }
}
describe('model-specific native configuration controls', () => {
  it('sends only explicitly selected native values and never opaque model config or guessed levels', () => {
    const view = setup()
    fireEvent.click(screen.getByRole('button', { name: /模型 Model A · Native default/ }))
    const dialog = screen.getByRole('dialog', { name: '选择模型' })
    expect(within(dialog).queryByRole('group', { name: '保留模型设置' })).toBeNull()
    const thinkingGroup = within(dialog).getByRole('group', { name: '原生思考' })
    fireEvent.change(within(thinkingGroup).getByRole('slider', { name: '原生思考' }), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(view.submit).toHaveBeenCalledWith({ text: 'Synthetic prompt', modelId: 'model-a', configOptions: { thought_level: 'vendor-deep-mode' } })
    view.rerender(<Composer {...view.props} selectedModelId="model-b" />)
    expect(screen.getByRole('button', { name: '模型 Model B' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(view.submit).toHaveBeenLastCalledWith({ text: 'Synthetic prompt', modelId: 'model-b' })
  })
  it('blocks vanished explicit settings until the user clears them, while old Nodes never receive config values', () => {
    const view = setup()
    fireEvent.click(screen.getByRole('button', { name: /模型 Model A · Native default/ }))
    const thinkingGroup = within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('group', { name: '原生思考' })
    fireEvent.change(within(thinkingGroup).getByRole('slider', { name: '原生思考' }), { target: { value: '1' } })
    view.rerender(<Composer {...view.props} catalog={{ ...catalog, configOptions: [] }} />)
    expect(screen.getByRole('button', { name: '发送消息' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '恢复 Harness 默认设置' }))
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(view.submit).toHaveBeenCalledWith({ text: 'Synthetic prompt', modelId: 'model-a' })
    view.rerender(<Composer {...view.props} sessionConfig={false} />)
    expect(screen.getByRole('button', { name: '模型 Model A' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(view.submit).toHaveBeenLastCalledWith({ text: 'Synthetic prompt', modelId: 'model-a' })
  })
})
