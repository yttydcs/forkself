import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionMenu, ContextMenu, Modal, Status, Tooltip, useFloatingPosition } from './ui'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function rectangle(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON() {} }
}

function mockMenuBounds(anchor: DOMRect, popup: DOMRect) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'menu' ? popup : anchor
  })
}

describe('useFloatingPosition alignment', () => {
  it.each([
    { align: undefined, anchorLeft: 120, popupWidth: 100, expectedLeft: 120 },
    { align: 'start' as const, anchorLeft: 120, popupWidth: 100, expectedLeft: 120 },
    { align: 'end' as const, anchorLeft: 120, popupWidth: 100, expectedLeft: 52 },
    { align: 'center' as const, anchorLeft: 120, popupWidth: 100, expectedLeft: 86 },
    { align: 'center' as const, anchorLeft: 8, popupWidth: 120, expectedLeft: 8 },
    { align: 'center' as const, anchorLeft: 335, popupWidth: 120, expectedLeft: 247 },
    { align: 'center' as const, anchorLeft: 120, popupWidth: 800, expectedLeft: 8 },
  ])('positions $align at $anchorLeft with width $popupWidth inside the viewport', ({ align, anchorLeft, popupWidth, expectedLeft }) => {
    vi.stubGlobal('innerWidth', 375)
    vi.stubGlobal('innerHeight', 640)
    const trigger = document.createElement('button'), popup = document.createElement('div')
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rectangle(anchorLeft, 120, 32, 32))
    vi.spyOn(popup, 'getBoundingClientRect').mockReturnValue(rectangle(0, 0, popupWidth, 28))
    const triggerRef = { current: trigger }, popupRef = { current: popup }
    const { result } = renderHook(() => useFloatingPosition({ open: true, triggerRef, popupRef, align, onClose: vi.fn() }))
    act(() => result.current.prepareHost())
    expect(result.current.position?.left).toBe(expectedLeft)
    const renderedWidth = Math.min(popupWidth, result.current.position!.maxWidth)
    expect(expectedLeft).toBeGreaterThanOrEqual(8)
    expect(expectedLeft + renderedWidth).toBeLessThanOrEqual(367)
  })
})

describe('Status', () => {
  it('renders idle as an accessible green dot without redundant text, while keeping labels for active/error states', () => {
    render(
      <div>
        <Status status="idle" />
        <Status status="running" />
        <Status status="error" />
      </div>,
    )

    const idle = screen.getByLabelText('等待消息')
    expect(idle.className).toContain('status-dot-only')
    expect(idle.querySelector('.sr-only')?.textContent).toBe('等待消息')
    expect(screen.getByText('正在运行').className).not.toContain('sr-only')
    expect(screen.getByText('出错').className).not.toContain('sr-only')
  })
})

describe('ActionMenu', () => {
  it('opens on trigger click, selects an item, and restores trigger focus', () => {
    const first = vi.fn()
    const second = vi.fn()
    render(
      <div>
        <ActionMenu
          label="更多操作"
          items={[
            { id: 'one', label: '在右侧拆分', onSelect: first },
            { id: 'two', label: '在下方拆分', onSelect: second },
          ]}
        />
        <button type="button">外部按钮</button>
      </div>,
    )

    const trigger = screen.getByRole('button', { name: '更多操作' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = screen.getByRole('menu', { name: '更多操作' })
    const items = screen.getAllByRole('menuitem')
    expect(items).toHaveLength(2)
    expect(document.activeElement).toBe(items[0])

    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(menu, { key: 'Home' })
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toBe(items[1])
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('menu')).toBe(menu)
    expect(document.activeElement).toBe(items[0])

    fireEvent.click(items[1])
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on Escape (returning focus) and outside pointer interaction', () => {
    render(
      <div>
        <ActionMenu
          label="会话菜单"
          items={[
            { id: 'tab', label: '在新工作区打开', onSelect: vi.fn() },
            { id: 'right', label: '在右侧打开', onSelect: vi.fn() },
          ]}
        />
        <button type="button">页面其他区域</button>
      </div>,
    )

    const trigger = screen.getByRole('button', { name: '会话菜单' })
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    const items = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(items[1])

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.pointerDown(screen.getByRole('button', { name: '页面其他区域' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('escapes a clipping rail, flips above its bottom trigger and clamps to the viewport', () => {
    vi.stubGlobal('innerWidth', 360)
    vi.stubGlobal('innerHeight', 600)
    mockMenuBounds(rectangle(350, 560, 28, 28), rectangle(0, 0, 180, 140))
    const view = render(<div data-testid="clipping-rail" style={{ height: 100, overflow: 'hidden' }}><ActionMenu label="底部资源" items={[{ id: 'open', label: '打开', onSelect: vi.fn() }]} /></div>)
    fireEvent.click(screen.getByRole('button', { name: '底部资源' }))
    const menu = screen.getByRole('menu')
    expect(menu.parentElement).toBe(document.body)
    expect(view.getByTestId('clipping-rail').contains(menu)).toBe(false)
    expect(menu.style.position).toBe('fixed')
    expect(menu.style.right).toBe('auto')
    expect(menu.dataset.placement).toBe('above')
    expect(menu.style.left).toBe('172px')
    expect(menu.style.top).toBe('416px')
  })

  it('constrains large menus on small viewports instead of placing options outside the screen', () => {
    vi.stubGlobal('innerWidth', 240)
    vi.stubGlobal('innerHeight', 180)
    mockMenuBounds(rectangle(100, 80, 28, 28), rectangle(0, 0, 800, 1200))
    render(<ActionMenu label="长菜单" items={[{ id: 'open', label: '长操作标题', onSelect: vi.fn() }]} />)
    fireEvent.click(screen.getByRole('button', { name: '长菜单' }))
    const menu = screen.getByRole('menu')
    expect(menu.style.left).toBe('8px')
    expect(menu.style.top).toBe('8px')
    expect(menu.style.maxWidth).toBe('224px')
    expect(menu.style.maxHeight).toBe('68px')
  })

  it('portals inside its dialog top layer and treats popup pointer events as internal', () => {
    const select = vi.fn()
    render(<dialog open aria-label="导航抽屉"><div style={{ overflow: 'hidden' }}><ActionMenu label="抽屉资源" items={[{ id: 'open', label: '打开会话', onSelect: select }]} /></div></dialog>)
    fireEvent.click(screen.getByRole('button', { name: '抽屉资源' }))
    const menu = screen.getByRole('menu')
    expect(menu.parentElement).toBe(screen.getByRole('dialog'))
    fireEvent.pointerDown(screen.getByRole('menuitem'))
    expect(screen.getByRole('menu')).toBe(menu)
    fireEvent.click(screen.getByRole('menuitem'))
    expect(select).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('allows internal scrolling, dismisses on ancestor scroll/resize and cleans its observer', () => {
    const disconnect = vi.fn()
    const observe = vi.fn()
    const created = vi.fn()
    vi.stubGlobal('ResizeObserver', class { constructor() { created() } observe = observe; disconnect = disconnect })
    const view = render(<><div data-testid="scroll-rail"><ActionMenu label="滚动菜单" items={[{ id: 'open', label: '打开', onSelect: vi.fn() }]} /></div><div data-testid="other-pane" /></>)
    const trigger = screen.getByRole('button', { name: '滚动菜单' })
    fireEvent.click(trigger)
    fireEvent.scroll(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.scroll(view.getByTestId('other-pane'))
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(created).toHaveBeenCalledOnce()
    expect(observe).toHaveBeenCalledOnce()
    fireEvent.scroll(view.getByTestId('scroll-rail'))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(disconnect).toHaveBeenCalledOnce()
    fireEvent.click(trigger)
    fireEvent.resize(window)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(disconnect).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('restores the trigger as the native Tab starting point (shift=%s)', (shiftKey) => {
    render(<><button>前一项</button><ActionMenu label="Tab 菜单" items={[{ id: 'open', label: '打开', onSelect: vi.fn() }]} /><button>后一项</button></>)
    const trigger = screen.getByRole('button', { name: 'Tab 菜单' })
    fireEvent.click(trigger)
    const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
    fireEvent(screen.getByRole('menu'), tab)
    expect(tab.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('opens nested submenu via keyboard or hover, navigates back with ArrowLeft, and selects submenu actions', async () => {
    const splitRight = vi.fn()
    const splitBottom = vi.fn()
    render(
      <ActionMenu
        label="打开方式"
        items={[
          { id: 'tab', label: '在新工作区打开', onSelect: vi.fn() },
          {
            id: 'split',
            label: '分屏打开',
            children: [
              { id: 'right', label: '在右侧打开', onSelect: splitRight },
              { id: 'bottom', label: '在下方打开', onSelect: splitBottom },
            ],
          },
        ]}
      />,
    )

    const trigger = screen.getByRole('button', { name: '打开方式' })
    fireEvent.click(trigger)
    const mainMenu = screen.getByRole('menu', { name: '打开方式' })
    const splitParent = screen.getByRole('menuitem', { name: '分屏打开' })
    expect(splitParent.getAttribute('aria-haspopup')).toBe('menu')
    expect(splitParent.getAttribute('aria-expanded')).toBe('false')

    fireEvent.keyDown(mainMenu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(splitParent)
    fireEvent.keyDown(mainMenu, { key: 'ArrowRight' })

    const subMenu = await screen.findByRole('menu', { name: '分屏打开' })
    expect(splitParent.getAttribute('aria-expanded')).toBe('true')
    const rightItem = within(subMenu).getByRole('menuitem', { name: '在右侧打开' })
    await waitFor(() => expect(document.activeElement).toBe(rightItem))

    // ArrowLeft closes submenu and returns focus to parent item
    fireEvent.keyDown(subMenu, { key: 'ArrowLeft' })
    expect(screen.queryByRole('menu', { name: '分屏打开' })).toBeNull()
    expect(document.activeElement).toBe(splitParent)

    // Hover opens submenu and clicking submenu item executes callback and closes all menus
    fireEvent.mouseEnter(splitParent)
    const reopenedSub = await screen.findByRole('menu', { name: '分屏打开' })
    const bottomItem = within(reopenedSub).getByRole('menuitem', { name: '在下方打开' })
    fireEvent.pointerDown(bottomItem)
    fireEvent.click(bottomItem)
    expect(splitBottom).toHaveBeenCalledOnce()
    expect(splitRight).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('Modal focus', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); this.querySelector<HTMLButtonElement>('button')?.focus() } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
  })

  it('preserves explicit React autoFocus and restores the external opener after unmount', async () => {
    function Example() {
      const [open, setOpen] = useState(false)
      return <><button onClick={() => setOpen(true)}>打开设置</button>{open ? <Modal title="设置" close={() => setOpen(false)}><form><input aria-label="第一个字段" /><input aria-label="明确初始字段" autoFocus /></form></Modal> : null}</>
    }
    render(<Example />)
    const opener = screen.getByRole('button', { name: '打开设置' })
    opener.focus()
    fireEvent.click(opener)
    expect(document.activeElement).toBe(screen.getByLabelText('明确初始字段'))
    fireEvent.click(screen.getByRole('button', { name: '关闭窗口' }))
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })

  it('prefers the first enabled form field to the close button without explicit autofocus', () => {
    render(<Modal title="连接" close={vi.fn()}><form><input type="hidden" /><input disabled aria-label="禁用字段" /><select aria-label="初始选择"><option>可用</option></select><input aria-label="后续字段" /></form></Modal>)
    expect(document.activeElement).toBe(screen.getByLabelText('初始选择'))
  })

  it('does not steal initial focus from a replacement dialog', async () => {
    function Example() {
      const [step, setStep] = useState(0)
      return <><button onClick={() => setStep(1)}>打开向导</button>{step === 1 ? <Modal key="first" title="第一步" close={() => setStep(0)}><button onClick={() => setStep(2)}>下一步</button></Modal> : null}{step === 2 ? <Modal key="second" title="第二步" close={() => setStep(0)}><form><input aria-label="第二步字段" autoFocus /></form></Modal> : null}</>
    }
    render(<Example />)
    const opener = screen.getByRole('button', { name: '打开向导' })
    opener.focus()
    fireEvent.click(opener)
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    await act(async () => {})
    expect(document.activeElement).toBe(screen.getByLabelText('第二步字段'))
  })

  it('keeps initial field focus during StrictMode effect cleanup and re-opening', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const view = render(<StrictMode><Modal title="严格模式" close={vi.fn()}><form><input aria-label="严格模式字段" autoFocus /></form></Modal></StrictMode>)
    await act(async () => {})
    expect(document.activeElement).toBe(screen.getByLabelText('严格模式字段'))
    view.unmount()
    await waitFor(() => expect(document.activeElement).toBe(opener))
    opener.remove()
  })

  it('keeps Tooltip open on keyboard focus while dismissing on pointer click without re-opening on synthetic focus', () => {
    render(<Tooltip content="会话详情提示"><button type="button">会话条目</button></Tooltip>)
    const btn = screen.getByRole('button', { name: '会话条目' })
    // Keyboard focus opens tooltip
    fireEvent.focus(btn)
    expect(screen.getByRole('tooltip').textContent).toBe('会话详情提示')
    fireEvent.blur(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()

    // Pointer click (pointerDown -> focus -> pointerUp -> click) must NOT leave tooltip stuck open
    fireEvent.mouseEnter(btn)
    expect(screen.getByRole('tooltip').textContent).toBe('会话详情提示')
    fireEvent.pointerDown(btn)
    fireEvent.focus(btn)
    fireEvent.pointerUp(btn)
    fireEvent.click(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('suppresses trigger hover tooltips on ActionMenu when showTooltip is false', () => {
    render(<ActionMenu label="侧栏操作" title="侧栏操作" showTooltip={false} items={[{ id: 'open', label: '打开', onSelect: vi.fn() }]} />)
    const trigger = screen.getByRole('button', { name: '侧栏操作' })
    expect(trigger.getAttribute('title')).toBeNull()
    expect(trigger.getAttribute('data-tooltip')).toBeNull()
    fireEvent.mouseEnter(trigger)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('clamps ContextMenu within viewport edges and dismisses on scroll, Escape, and outside click', () => {
    const onClose = vi.fn()
    const onSelect = vi.fn()
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 300 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'menu') {
        return { left: 0, top: 0, right: 200, bottom: 160, width: 200, height: 160, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
      }
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })

    try {
      const view = render(
        <ContextMenu
          open
          x={390}
          y={290}
          label="右键菜单"
          items={[{ id: 'a', label: '操作 A', onSelect }]}
          onClose={onClose}
        />,
      )
      const menu = screen.getByRole('menu', { name: '右键菜单' })
      // Flipped/clamped inside 400x300 viewport with 8px edge margin: left <= 400 - 8 - 200 = 192, top <= 300 - 8 - 160 = 132
      expect(Number.parseFloat(menu.style.left)).toBeLessThanOrEqual(192)
      expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8)
      expect(Number.parseFloat(menu.style.top)).toBeLessThanOrEqual(132)
      expect(Number.parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8)

      // Scroll outside closes menu
      fireEvent.scroll(window)
      expect(onClose).toHaveBeenCalledTimes(1)

      // Escape closes menu
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(2)

      // Selecting item invokes onSelect and closes menu
      fireEvent.click(screen.getByRole('menuitem', { name: '操作 A' }))
      expect(onSelect).toHaveBeenCalledOnce()
      expect(onClose).toHaveBeenCalledTimes(3)
      view.unmount()
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    }
  })
})
