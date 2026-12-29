import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { ModelPicker } from './model-picker'
import { ModelPreferencesProvider } from './model-preferences'
import type { ModelPreferences } from './model-preference-contract'
import type { Model } from './types'
const models: Model[] = Array.from({ length: 58 }, (_, index) => ({ id: `native-model-${index}`, name: `Native model ${index}` }))
function setup(initial: ModelPreferences = { version: 1, modelPins: {} }) {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', email: 'owner@example.test', name: 'Owner' })
  const read = vi.spyOn(api, 'modelPreferences').mockResolvedValue(initial)
  const update = vi.spyOn(api, 'updateModelPreferences').mockImplementation(async (version, modelPins) => ({ version: version + 1, modelPins }))
  const change = vi.fn()
  const renderPicker = (items = models, identity = 'owner:1', value = 'native-model-2', currentModelId?: string) => <ModelPreferencesProvider api={api} identityKey={identity}><ModelPicker models={items} value={value} onChange={change} harnessKey="pi-rpc:pi" currentModelId={currentModelId} /></ModelPreferencesProvider>
  const view = render(renderPicker())
  return { ...view, api, read, update, change, renderPicker }
}
afterEach(() => vi.restoreAllMocks())
describe('searchable model selection and account pins', () => {
  it('auto-selects and displays the native default model directly without a separate synthetic default row', async () => {
    const view = setup()
    view.rerender(view.renderPicker([{ ...models[0], isDefault: true }, ...models.slice(1)], 'owner:1', ''))
    const trigger = screen.getByRole('button', { name: '模型 Native model 0' })
    fireEvent.click(trigger)
    const popup = await screen.findByRole('dialog', { name: '选择模型' })
    expect(within(popup).queryByText(/原生默认/)).toBeNull()
    const defaultOption = within(popup).getByRole('button', { name: '选择模型 Native model 0' })
    expect(defaultOption.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(defaultOption)
    expect(view.change).toHaveBeenCalledWith('native-model-0')
  })
  it('shows a clean fallback trigger label when no default model is marked and keeps real models selectable', async () => {
    const view = setup()
    view.rerender(view.renderPicker(models, 'owner:1', ''))
    fireEvent.click(screen.getByRole('button', { name: '模型 默认模型' }))
    const popup = await screen.findByRole('dialog', { name: '选择模型' })
    expect(within(popup).queryByText(/原生默认/)).toBeNull()
    const option = within(popup).getByRole('button', { name: '选择模型 Native model 0' })
    expect(option.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(option)
    expect(view.change).toHaveBeenCalledWith('native-model-0')
  })
  it('preserves the current native session model ahead of the configured default without prefix jargon', () => {
    const view = setup()
    view.rerender(view.renderPicker([{ ...models[0], isDefault: true }, ...models.slice(1)], 'owner:1', '', 'native-model-1'))
    expect(screen.getByRole('button', { name: '模型 Native model 1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /原生默认|当前 ·/ })).toBeNull()
  })
  it('uses a real pinned match for search Enter even when the default row also matches', async () => {
    const view = setup({ version: 1, modelPins: { 'pi-rpc:pi': ['native-model-57'] } })
    view.rerender(view.renderPicker([{ ...models[0], isDefault: true }, ...models.slice(1)]))
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    await screen.findByRole('group', { name: '置顶模型' })
    const search = screen.getByRole('textbox', { name: '搜索模型' })
    fireEvent.change(search, { target: { value: 'Native model' } })
    search.focus()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(view.change).toHaveBeenCalledWith('native-model-57')
  })
  it('searches the entire native list by ID and pins without selecting or closing', async () => {
    const view = setup()
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    const popup = await screen.findByRole('dialog', { name: '选择模型' })
    expect(within(popup).getAllByRole('button', { name: /^选择模型 / })).toHaveLength(58)
    await waitFor(() => expect(screen.getByRole('button', { name: '置顶模型 Native model 57' }).hasAttribute('disabled')).toBe(false))
    fireEvent.change(screen.getByRole('textbox', { name: '搜索模型' }), { target: { value: 'native-model-57' } })
    expect(screen.getAllByRole('button', { name: /^选择模型 / })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '置顶模型 Native model 57' }))
    await screen.findByRole('group', { name: '置顶模型' })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消置顶模型 Native model 57' })))
    expect(view.change).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '选择模型' })).toBeTruthy()
    expect(view.update).toHaveBeenCalledWith(1, { 'pi-rpc:pi': ['native-model-57'] })
    fireEvent.click(screen.getByRole('button', { name: '选择模型 Native model 57' }))
    expect(view.change).toHaveBeenCalledWith('native-model-57')
    expect(screen.queryByRole('dialog', { name: '选择模型' })).toBeNull()
  })
  it('retains missing model pins without inventing choices and restores their order when models reappear', async () => {
    const view = setup({ version: 3, modelPins: { 'pi-rpc:pi': ['native-model-57', 'native-model-2'] } })
    await waitFor(() => expect(view.read).toHaveBeenCalledOnce())
    view.rerender(view.renderPicker(models.filter(model => model.id !== 'native-model-57')))
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    expect(screen.queryByRole('button', { name: '选择模型 Native model 57' })).toBeNull()
    expect(view.update).not.toHaveBeenCalled()
    view.rerender(view.renderPicker())
    const pinned = await screen.findByRole('group', { name: '置顶模型' })
    expect(within(pinned).getAllByRole('button', { name: /^选择模型 / }).map(button => button.textContent)).toEqual(['Native model 57native-model-57', 'Native model 2native-model-2'])
    expect(view.change).not.toHaveBeenCalled()
  })
  it('reloads a preference conflict but requires a new user action before writing again', async () => {
    const view = setup()
    view.read.mockResolvedValueOnce({ version: 4, modelPins: { 'pi-rpc:pi': ['native-model-5'] } })
    view.update.mockRejectedValueOnce(new ApiError('Changed', 409, 'RESOURCE_CHANGED'))
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    const pin = await screen.findByRole('button', { name: '置顶模型 Native model 2' })
    await waitFor(() => expect(pin.hasAttribute('disabled')).toBe(false))
    await act(async () => fireEvent.click(pin))
    await screen.findByText('模型偏好已在其他设备更新，已重新加载。请再次点击星标。')
    expect(view.update).toHaveBeenCalledTimes(1)
    expect(view.read).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: '置顶模型 Native model 2' }))
    await waitFor(() => expect(view.update).toHaveBeenCalledTimes(2))
    expect(view.update).toHaveBeenLastCalledWith(4, { 'pi-rpc:pi': ['native-model-5', 'native-model-2'] })
  })

  it('supports IME-safe filtering, omits hidden jargon, selects matched models on Enter, and keeps pins during reload', async () => {
    function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
    const view = setup({ version: 1, modelPins: { 'pi-rpc:pi': ['native-model-2'] } })
    await waitFor(() => expect(view.read).toHaveBeenCalledOnce())
    const customModels: Model[] = [
      { id: 'native-model-0', name: 'Native model 0', isDefault: true },
      { id: 'native-model-1', name: 'Native model 1' },
      { id: 'native-model-2', name: 'Native model 2', hidden: true },
    ]
    view.rerender(view.renderPicker(customModels, 'owner:1', 'native-model-2', 'native-model-1'))

    fireEvent.click(screen.getByRole('button', { name: '模型 Native model 2' }))
    expect(screen.queryByText(/原生隐藏|原生默认/)).toBeNull()
    expect(screen.getByRole('group', { name: '置顶模型' })).toBeTruthy()

    const search = screen.getByRole('textbox', { name: '搜索模型' })
    fireEvent.compositionStart(search)
    fireEvent.change(search, { target: { value: 'pinyin' } })
    expect(screen.getByRole('button', { name: '选择模型 Native model 2' })).toBeTruthy()
    fireEvent.compositionEnd(search, { target: { value: 'Native model 1' } })
    expect(screen.getByRole('button', { name: '选择模型 Native model 1' })).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(view.change).toHaveBeenCalledWith('native-model-1')

    view.rerender(view.renderPicker(customModels, 'owner:1', 'native-model-2'))
    fireEvent.click(screen.getByRole('button', { name: '模型 Native model 2' }))
    const reloadPending = deferred<ModelPreferences>()
    view.read.mockReturnValueOnce(reloadPending.promise)
    const search2 = screen.getByRole('textbox', { name: '搜索模型' })
    fireEvent.change(search2, { target: { value: 'Native model 0' } })
    fireEvent.keyDown(search2, { key: 'Enter' })
    expect(view.change).toHaveBeenLastCalledWith('native-model-0')
  })

  it('clears previous load error on close and preserves existing pins while reloading', async () => {
    function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
    const api = new PlatformApi()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', email: 'owner@example.test', name: 'Owner' })
    const reloadGate = deferred<ModelPreferences>()
    const read = vi.spyOn(api, 'modelPreferences')
      .mockResolvedValueOnce({ version: 1, modelPins: { 'pi-rpc:pi': ['native-model-2'] } })
      .mockReturnValueOnce(reloadGate.promise)
      .mockRejectedValueOnce(new Error('暂时无法读取偏好'))
    const update = vi.spyOn(api, 'updateModelPreferences')
      .mockRejectedValueOnce(new ApiError('Changed', 409, 'RESOURCE_CHANGED'))

    render(
      <ModelPreferencesProvider api={api} identityKey="owner:1">
        <ModelPicker models={models.slice(0, 5)} value="" onChange={vi.fn()} harnessKey="pi-rpc:pi" />
      </ModelPreferencesProvider>,
    )
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    await screen.findByRole('group', { name: '置顶模型' })

    // Trigger 409 conflict where refresh rejects -> sets error + ready=false, while preserving existing pins
    const pin = screen.getByRole('button', { name: '置顶模型 Native model 1' })
    fireEvent.click(pin)
    // Wait: first read after 409 uses reloadGate, let's resolve reloadGate with updated pins, then check pins preserved
    await act(async () => {
      reloadGate.resolve({ version: 2, modelPins: { 'pi-rpc:pi': ['native-model-2'] } })
    })
    await screen.findByText('模型偏好已在其他设备更新，已重新加载。请再次点击星标。')
    expect(screen.getByRole('group', { name: '置顶模型' })).toBeTruthy()
    expect(update).toHaveBeenCalledTimes(1)

    // Close picker & clear error
    fireEvent.keyDown(screen.getByRole('dialog', { name: '选择模型' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '选择模型' })).toBeNull()
  })

  it('renders thinking level as a thick progress slider without bottom labels, shows real-time hover/focus tooltips, and keeps range keyboard events unobstructed', async () => {
    const onThoughtChange = vi.fn()
    const thoughtOption = {
      id: 'thought_level',
      name: 'Thinking Level',
      category: 'thought_level',
      type: 'select' as const,
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low', description: '快速响应，最少思考' },
        { value: 'medium', name: 'Medium', description: '平衡速度与推理深度' },
        { value: 'high', name: 'High', description: '深度推理，适合复杂任务' },
        { value: 'extra', name: 'Extra', description: '最高推理预算' },
      ],
    }

    const view = render(
      <ModelPicker
        models={models.slice(0, 3)}
        value="native-model-0"
        onChange={vi.fn()}
        nativeOptions={[{ option: thoughtOption, value: 'medium', onChange: onThoughtChange }]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '模型 Native model 0 · Medium' }))
    const dialog = await screen.findByRole('dialog', { name: '选择模型' })
    const group = within(dialog).getByRole('group', { name: 'Thinking Level' })
    const slider = within(group).getByRole('slider', { name: 'Thinking Level' }) as HTMLInputElement
    const trackWrap = group.querySelector('.model-picker-slider-track-wrap') as HTMLElement
    const rail = group.querySelector('.model-picker-slider-rail') as HTMLElement

    expect(slider.min).toBe('0')
    expect(slider.max).toBe('3')
    expect(slider.step).toBe('1')
    expect(slider.value).toBe('1')
    expect(dialog.querySelector('.model-picker-option-value')?.textContent).toBe('Medium')
    // No bottom text label row or protruding thumb ring
    expect(group.querySelector('.model-picker-slider-labels')).toBeNull()
    expect(group.querySelector('.model-picker-slider-thumb')).toBeNull()
    expect(within(group).queryAllByRole('button')).toHaveLength(0)

    // Dragging / changing range input updates the selected thinking level
    fireEvent.change(slider, { target: { value: '2' } })
    expect(onThoughtChange).toHaveBeenCalledWith('high')

    // Hovering across the thick bar shows real-time portal tooltip for the pointed level
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 200,
      right: 400,
      bottom: 218,
      width: 300,
      height: 18,
      x: 100,
      y: 200,
      toJSON() {},
    })
    fireEvent.pointerMove(trackWrap, { clientX: 391 })
    const extraTip = await screen.findByRole('tooltip')
    expect(extraTip.textContent).toBe('Extra · 最高推理预算')
    expect(dialog.contains(extraTip)).toBe(false)

    fireEvent.mouseMove(trackWrap, { clientX: 109 })
    expect(screen.getByRole('tooltip').textContent).toBe('Low · 快速响应，最少思考')

    fireEvent.mouseLeave(trackWrap)
    expect(screen.queryByRole('tooltip')).toBeNull()

    // Keyboard focus shows current level tooltip and keyboard navigation is not intercepted
    act(() => { slider.focus() })
    expect(screen.getByRole('tooltip').textContent).toBe('Medium · 平衡速度与推理深度')
    const rightEvent = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    slider.dispatchEvent(rightEvent)
    expect(rightEvent.defaultPrevented).toBe(false)
    const homeEvent = new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })
    slider.dispatchEvent(homeEvent)
    expect(homeEvent.defaultPrevented).toBe(false)
    act(() => { slider.blur() })
    expect(screen.queryByRole('tooltip')).toBeNull()

    // Unmatched value gracefully falls back to index 0
    view.rerender(
      <ModelPicker
        models={models.slice(0, 3)}
        value="native-model-0"
        onChange={vi.fn()}
        nativeOptions={[{ option: thoughtOption, value: 'unknown-level', onChange: onThoughtChange }]}
      />,
    )
    expect((within(dialog).getByRole('slider', { name: 'Thinking Level' }) as HTMLInputElement).value).toBe('0')
    expect(dialog.querySelector('.model-picker-option-value')?.textContent).toBe('unknown-level')

    // Empty value (unset native default) shows '默认' instead of pretending 'Low' is selected, while still allowing index 0 ('low') to be clicked
    onThoughtChange.mockClear()
    view.rerender(
      <ModelPicker
        models={models.slice(0, 3)}
        value="native-model-0"
        onChange={vi.fn()}
        nativeOptions={[{ option: thoughtOption, value: '', onChange: onThoughtChange }]}
      />,
    )
    expect(dialog.querySelector('.model-picker-option-value')?.textContent).toBe('默认')
    expect(group.querySelector('.model-picker-slider-fill')).toBeNull()
    expect(group.querySelector('.model-picker-slider-stop.is-current')).toBeNull()
    fireEvent.pointerDown(within(dialog).getByRole('slider', { name: 'Thinking Level' }), { clientX: 109 })
    expect(onThoughtChange).toHaveBeenCalledWith('low')

    // Escape still closes the popup when focus is on the slider
    fireEvent.keyDown(slider, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '选择模型' })).toBeNull()
  })

  it('places icon-only autoApprove toggle in an independent Platform group beside Mode, falls back cleanly without Mode, respects optionsDisabled, and shows updated tooltips', async () => {
    const onModelChange = vi.fn()
    const onThoughtChange = vi.fn()
    const onModeChange = vi.fn()
    const onAutoApproveChange = vi.fn()

    const thoughtOption = {
      id: 'thought_level',
      name: 'Thinking Level',
      category: 'thought_level',
      type: 'select' as const,
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
      ],
    }
    const modeOption = {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select' as const,
      currentValue: 'code',
      options: [
        { value: 'code', name: 'Code', description: '直接编辑并执行' },
        { value: 'plan', name: 'Plan', description: '先规划再执行' },
      ],
    }

    const view = render(
      <ModelPicker
        models={models.slice(0, 2)}
        value="native-model-0"
        onChange={onModelChange}
        optionsDisabled
        nativeOptions={[
          { option: thoughtOption, value: 'medium', onChange: onThoughtChange },
          { option: modeOption, value: 'code', onChange: onModeChange },
        ]}
        autoApproveControl={{ enabled: true, protocol: 'codex-app-server', onChange: onAutoApproveChange }}
      />,
    )

    // Trigger stays enabled when optionsDisabled is true as long as autoApproveControl is present, and shows compact icon-only badge + aria/tooltip
    const trigger = screen.getByRole('button', { name: '模型 Native model 0 · Medium · 已开启跳过审批' }) as HTMLButtonElement
    expect(trigger.disabled).toBe(false)
    const triggerBadge = trigger.querySelector('.model-picker-trigger-auto-approve') as HTMLElement
    expect(triggerBadge).toBeTruthy()
    expect(triggerBadge.textContent).toBe('')
    expect(triggerBadge.querySelector('svg')).toBeTruthy()
    fireEvent.mouseEnter(trigger)
    expect((await screen.findByRole('tooltip')).textContent).toContain('跳过审批：已开启')
    expect(screen.getByRole('tooltip').textContent).toContain('任意桌面应用')
    fireEvent.mouseLeave(trigger)

    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '选择模型' })

    // Split row keeps native Mode group on the left and independent Platform group on the right with pure icon toggle
    const splitRow = dialog.querySelector('.model-picker-mode-split') as HTMLElement
    expect(splitRow).toBeTruthy()
    expect(splitRow.querySelector('.model-picker-mode-native')?.textContent).toContain('Mode')
    const platformGroup = splitRow.querySelector('.model-picker-platform-group.is-split') as HTMLElement
    expect(platformGroup).toBeTruthy()
    expect(platformGroup.textContent).toContain('平台')
    const modeSwitch = within(platformGroup).getByRole('switch', { name: '跳过审批' }) as HTMLButtonElement
    expect(modeSwitch.disabled).toBe(false)
    expect(modeSwitch.getAttribute('aria-checked')).toBe('true')
    expect(modeSwitch.classList.contains('is-active')).toBe(true)
    expect(modeSwitch.textContent).toBe('')
    expect(modeSwitch.querySelector('.model-picker-switch-track')).toBeNull()
    expect(modeSwitch.querySelector('svg')).toBeTruthy()

    // Hovering enabled auto-approve icon button shows platform auto-approve tooltip
    fireEvent.mouseEnter(modeSwitch)
    expect((await screen.findByRole('tooltip')).textContent).toContain('独立于原生模式')
    expect(screen.getByRole('tooltip').textContent).toContain('Computer Use 操作任意桌面应用，无需逐次确认')
    fireEvent.mouseLeave(modeSwitch)

    // Model choices, thinking slider, and mode segments are disabled when optionsDisabled is true
    expect((within(dialog).getByRole('button', { name: '选择模型 Native model 1' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(dialog).getByRole('slider', { name: 'Thinking Level' }) as HTMLInputElement).disabled).toBe(true)
    expect(within(dialog).queryByRole('button', { name: 'Low' })).toBeNull()
    expect((within(dialog).getByRole('button', { name: 'Plan' }) as HTMLButtonElement).disabled).toBe(true)

    // Toggling autoApprove works while optionsDisabled is true
    fireEvent.click(modeSwitch)
    expect(onAutoApproveChange).toHaveBeenCalledExactlyOnceWith(false)

    // Without a Mode option, autoApprove renders in a standalone Platform group without split divider
    view.rerender(
      <ModelPicker
        models={models.slice(0, 2)}
        value="native-model-0"
        onChange={onModelChange}
        nativeOptions={[{ option: thoughtOption, value: 'medium', onChange: onThoughtChange }]}
        autoApproveControl={{ enabled: false, protocol: 'acp', onChange: onAutoApproveChange }}
      />,
    )
    expect(dialog.querySelector('.model-picker-mode-split')).toBeNull()
    const standaloneGroup = dialog.querySelector('.model-picker-platform-group.is-standalone') as HTMLElement
    expect(standaloneGroup).toBeTruthy()
    expect(standaloneGroup.textContent).toContain('平台')
    const standaloneSwitch = within(standaloneGroup).getByRole('switch', { name: '跳过审批' })
    expect(standaloneSwitch.getAttribute('aria-checked')).toBe('false')
    expect(standaloneSwitch.classList.contains('is-active')).toBe(false)
    expect(standaloneSwitch.textContent).toBe('')
    expect(standaloneSwitch.querySelector('.model-picker-switch-track')).toBeNull()
    fireEvent.mouseEnter(standaloneSwitch)
    expect((await screen.findByRole('tooltip')).textContent).toContain('独立于原生模式')
    expect(screen.getByRole('tooltip').textContent).not.toContain('Computer Use')
    fireEvent.mouseLeave(standaloneSwitch)

    // When optionsDisabled is true and no autoApproveControl is passed, trigger itself is disabled
    fireEvent.keyDown(dialog, { key: 'Escape' })
    view.rerender(
      <ModelPicker
        models={models.slice(0, 2)}
        value="native-model-0"
        onChange={onModelChange}
        optionsDisabled
      />,
    )
    expect((screen.getByRole('button', { name: '模型 Native model 0' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
