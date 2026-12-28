import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { activateTab, renameWorkspaceTab, reorderTabs, setWorkspaceTabLocked } from '@/workspace-state'
import type { WorkspaceState, WorkspaceTab } from '@/workspace-state'
import type { WorkspaceDragSource } from './types'
import { WorkspaceTabBar } from './WorkspaceTabBar'

const toast = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('@/toast', () => ({ useToast: () => toast }))
beforeEach(() => vi.clearAllMocks())

function setup(count = 3, confirm = Promise.resolve()) {
  const tabs: WorkspaceTab[] = Array.from({ length: count }, (_, i) => ({
    id: String(i), focusedPaneId: 'p' + i,
    root: { type: 'pane', id: 'p' + i, resource: { kind: 'session', sessionId: '会话' + i } },
  }))
  const rename = vi.fn(), drop = vi.fn(), close = vi.fn()
  function Harness() {
    const [workspace, setWorkspace] = useState<WorkspaceState>({ tabs, activeTabId: '0' })
    const [drag, setDrag] = useState<WorkspaceDragSource | null>(null)
    return <WorkspaceTabBar
      workspace={workspace} activeTabId={workspace.activeTabId} activeDrag={drag} tabDropIndex={null}
      title={resource => resource.kind === 'session' ? resource.sessionId : ''} remoteViewList={[]}
      onActivateTab={id => setWorkspace(prev => activateTab(prev, id))}
      onLockTab={(id, locked) => setWorkspace(prev => setWorkspaceTabLocked(prev, id, locked))}
      onRenameTab={(id, alias) => {
        rename(id, alias)
        setWorkspace(prev => renameWorkspaceTab(prev, id, alias))
      }}
      onStartWorkspaceDrag={(_, source) => setDrag(source)} onEndWorkspaceDrag={() => setDrag(null)}
      onTabBarDrop={async (_, index) => {
        if (drag?.kind !== 'tab' || index === undefined) return
        setDrag(null)
        await confirm
        drop(index)
        setWorkspace(prev => reorderTabs(prev, drag.tabId, index))
      }}
      onRequestLayoutClose={close} onReorderTabs={vi.fn()} setTabDropIndex={vi.fn()} onOpen={vi.fn()}
      onOpenMobileRail={vi.fn()} onFocusRemoteView={vi.fn()} onRequestCloseRemoteView={vi.fn()}
    />
  }
  render(<Harness />)
  return { rename, drop, close }
}

const input = () => screen.getByRole<HTMLInputElement>('textbox', { name: '工作区标签名称' })
const first = () => screen.getAllByRole('tab')[0]

describe('workspace tab wheel scrolling', () => {
  function strip(count: number, width: number) {
    setup(count)
    const list = screen.getByRole('tablist')
    Object.defineProperties(list, {
      clientWidth: { value: 320 }, scrollWidth: { value: width },
    })
    return list
  }

  it('scrolls in both directions, handles wheel units and releases the page at either edge', () => {
    const list = strip(6, 760)
    expect(fireEvent.wheel(first(), { deltaY: -10 })).toBe(true)
    expect(fireEvent.wheel(first(), { deltaY: 80 })).toBe(false)
    expect(list.scrollLeft).toBe(80)
    expect(fireEvent.wheel(list, { deltaY: -2, deltaMode: 1 })).toBe(false)
    expect(list.scrollLeft).toBe(48)
    fireEvent.wheel(list, { deltaY: 1, deltaMode: 2 })
    expect(list.scrollLeft).toBe(368)
    fireEvent.wheel(list, { deltaY: 100 })
    expect(list.scrollLeft).toBe(440)
    expect(fireEvent.wheel(list, { deltaY: 50 })).toBe(true)
    expect(first().getAttribute('aria-selected')).toBe('true')
  })

  it('leaves native horizontal gestures, shortcuts, neighbouring buttons and drag scrolling alone', () => {
    const list = strip(6, 760)
    for (const options of [{ deltaX: 60 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
      expect(fireEvent.wheel(list, { deltaY: 40, ...options })).toBe(true)
    }
    expect(fireEvent.wheel(screen.getByRole('button', { name: '新建工作区' }), { deltaY: 40 })).toBe(true)
    dragAt(first(), 'dragstart', 10)
    expect(fireEvent.wheel(list, { deltaY: 40 })).toBe(true)
    expect(list.scrollLeft).toBe(0)
    fireEvent.dragEnd(first())
    expect(fireEvent.wheel(list, { deltaY: 40 })).toBe(false)
    expect(list.scrollLeft).toBe(40)
  })

  it('does not consume a wheel event without overflow', () => {
    const list = strip(1, 320)
    expect(fireEvent.wheel(list, { deltaY: 120 })).toBe(true)
    expect(list.scrollLeft).toBe(0)
  })

  it('overlays the scrollbar on hover and keeps wheel scrolling over the track', async () => {
    vi.stubGlobal('ResizeObserver', class extends ResizeObserver {
      constructor(notify: ResizeObserverCallback) {
        super(notify)
        this.observe = () => notify([], this)
      }
    })
    try {
      const list = strip(6, 760)
      Object.defineProperty(list, 'offsetWidth', { value: 320 })
      const area = list.closest('.workspace-tab-strip')!
      const track = () => area.querySelector<HTMLElement>('.workspace-tab-scrollbar')
      expect(track()).toBeNull()
      fireEvent.pointerEnter(area)
      await waitFor(() => expect(track()?.style.position).toBe('absolute'))
      expect(list.contains(track())).toBe(false)
      expect(fireEvent.wheel(track()!, { deltaY: 60 })).toBe(false)
      expect(list.scrollLeft).toBe(60)
      fireEvent.pointerLeave(area)
      await waitFor(() => expect(track()).toBeNull())
      expect(list.scrollLeft).toBe(60)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses the existing scroll event to update the virtual tab window', () => {
    const list = strip(1000, 163000)
    fireEvent.wheel(list, { deltaY: 163 * 500 })
    fireEvent.scroll(list)
    expect(screen.getByRole('tab', { name: '会话500' })).toBeTruthy()
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('会话0')
  })
})

describe('workspace tab controls', () => {
  it('locks independently without activating, renaming or closing the tab', () => {
    const { rename, close } = setup()
    const lock = screen.getByRole('button', { name: '锁定工作区标签 2：会话1', pressed: false })
    fireEvent.click(lock)
    fireEvent.doubleClick(lock)
    expect(lock.getAttribute('aria-pressed')).toBe('true')
    expect(first().getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('textbox')).toBeNull()
    const second = screen.getAllByRole('tab')[1]
    fireEvent.doubleClick(second)
    fireEvent.change(input(), { target: { value: '双屏' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(rename).toHaveBeenCalledExactlyOnceWith('1', '双屏')
    expect(screen.getByRole('button', { name: '锁定工作区标签 2：双屏', pressed: true })).toBe(lock)
    expect(screen.queryByRole('button', { name: '关闭工作区 2' })).toBeNull()
    expect(screen.getByRole('button', { name: '关闭工作区 1' })).toBeTruthy()
    fireEvent.keyDown(second, { key: 'Delete' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(lock)
    expect(lock.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('button', { name: '关闭工作区 2' })).toBeTruthy()
    fireEvent.keyDown(second, { key: 'Delete' })
    expect(close).toHaveBeenCalledExactlyOnceWith({ kind: 'tab', tabId: '1' })
  })

  it('disables bulk close when all other tabs are locked', () => {
    const { close } = setup(2)
    fireEvent.click(screen.getByRole('button', { name: '锁定工作区标签 2：会话1' }))
    fireEvent.click(screen.getByRole('button', { name: '工作区标签列表与排序' }))
    const action = screen.getByRole<HTMLButtonElement>('menuitem', { name: '关闭其他工作区标签' })
    expect(action.disabled).toBe(true)
    fireEvent.click(action)
    expect(close).not.toHaveBeenCalled()
  })

  it('only shows the single-pane title tooltip when the label is clipped', async () => {
    setup(1)
    const tab = first()
    Object.defineProperty(tab, 'clientWidth', { value: 90 })
    fireEvent.mouseEnter(tab)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseLeave(tab)
    Object.defineProperty(tab, 'scrollWidth', { value: 130 })
    fireEvent.mouseEnter(tab)
    expect((await screen.findByRole('tooltip')).textContent).toBe('会话0')
  })

  it('edits in place, respects IME and keyboard navigation, and clears back to the original title', () => {
    const { rename, close } = setup()
    fireEvent.doubleClick(first())
    expect(document.activeElement).toBe(input())
    expect(input().value).toBe('会话0')
    expect(input().selectionEnd).toBe(input().value.length)
    expect(fireEvent.dragStart(input())).toBe(false)
    fireEvent.change(input(), { target: { value: '  现场复查  ' } })
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input(), { key: 'Delete' })
    expect(rename).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(rename).toHaveBeenCalledExactlyOnceWith('0', '现场复查')
    expect(first().textContent).toBe('现场复查')
    fireEvent.keyDown(first(), { key: 'F2' })
    fireEvent.change(input(), { target: { value: '取消的名称' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(first().textContent).toBe('现场复查')
    expect(rename).toHaveBeenCalledOnce()
    fireEvent.doubleClick(first())
    fireEvent.change(input(), { target: { value: '   ' } })
    fireEvent.blur(input())
    expect(first().textContent).toBe('会话0')
  })

  it('supports single-tab menus and validates Unicode characters before saving', async () => {
    const { rename } = setup(1)
    const menu = screen.getByRole('button', { name: '工作区标签列表与排序' })
    fireEvent.click(menu)
    fireEvent.click(await screen.findByRole('menuitem', { name: '重命名当前标签' }))
    const name = '🪐'.repeat(100)
    fireEvent.change(input(), { target: { value: name + 'x' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(toast.warning).toHaveBeenCalledOnce()
    expect(rename).not.toHaveBeenCalled()
    fireEvent.change(input(), { target: { value: name } })
    fireEvent.blur(input())
    expect(rename).toHaveBeenCalledExactlyOnceWith('0', name)
    fireEvent.click(menu)
    expect(await screen.findByRole('menuitem', { name: '切换到工作区标签 1：' + name })).toBeTruthy()
  })
})

function dragAt(el: HTMLElement, type: 'dragstart' | 'dragover' | 'drop', clientX: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX })
  Object.defineProperty(event, 'dataTransfer', { value: {} })
  fireEvent(el, event)
}

describe('workspace reorder preview', () => {
  it('shifts unequal widths at the midpoint, holds while confirming and reorders just once on drop', async () => {
    let approve!: () => void
    const { drop } = setup(3, new Promise<void>(resolve => { approve = resolve }))
    fireEvent.click(screen.getByRole('button', { name: '锁定工作区标签 1：会话0' }))
    const list = screen.getByRole('tablist')
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 400, 30))
    const tabs = screen.getAllByRole('tab').map(el => el.parentElement!)
    tabs.forEach((el, i) => Object.defineProperties(el, {
      offsetLeft: { value: [0, 115, 258][i] }, offsetWidth: { value: [112, 140, 132][i] },
    }))
    vi.spyOn(tabs[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 112, 30))
    dragAt(first(), 'dragstart', 30)
    // Grabbed 20px from the left, the right edge reaches the next midpoint at x=103.
    dragAt(tabs[1], 'dragover', 102)
    expect(tabs[1].style.transform).toBe('')
    dragAt(tabs[1], 'dragover', 103)
    expect(tabs[1].style.transform).toBe('translateX(-115px)')
    expect(tabs[0].style.transform).toBe('translateX(143px)')
    dragAt(tabs[2], 'dragover', 243)
    expect(tabs[2].style.transform).toBe('translateX(-115px)')
    expect(drop).not.toHaveBeenCalled()
    dragAt(tabs[2], 'drop', 243)
    fireEvent.dragEnd(first())
    expect(tabs[2].style.transform).toBe('translateX(-115px)')
    await act(async () => { approve() })
    expect(drop).toHaveBeenCalledExactlyOnceWith(2)
    expect(screen.getAllByRole('tab').map(el => el.textContent)).toEqual(['会话1', '会话2', '会话0'])
    expect(screen.getByRole('button', { name: '锁定工作区标签 3：会话0', pressed: true })).toBeTruthy()
    expect(tabs.every(el => el.style.transform === '')).toBe(true)
  })

  it('moves left using the grabbed edge and restores neighbours when reversing direction', async () => {
    const { drop } = setup(3)
    vi.spyOn(screen.getByRole('tablist'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 30))
    const buttons = screen.getAllByRole('tab')
    const tabs = buttons.map(el => el.parentElement!)
    tabs.forEach((el, i) => Object.defineProperties(el, {
      offsetLeft: { value: i * 115 }, offsetWidth: { value: 112 },
    }))
    vi.spyOn(tabs[2], 'getBoundingClientRect').mockReturnValue(new DOMRect(230, 0, 112, 30))
    dragAt(buttons[2], 'dragstart', 320)
    dragAt(tabs[1], 'dragover', 260)
    expect(tabs[1].style.transform).toBe('translateX(115px)')
    expect(tabs[0].style.transform).toBe('')
    dragAt(tabs[1], 'dragover', 262)
    expect(tabs[1].style.transform).toBe('')
    await act(async () => { dragAt(tabs[1], 'drop', 260) })
    expect(drop).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('accounts for horizontal scrolling in a virtual strip and cancels without moving tabs', () => {
    const { drop } = setup(1000)
    const list = screen.getByRole('tablist')
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 0, 480, 30))
    const source = first()
    vi.spyOn(source.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 0, 160, 30))
    dragAt(source, 'dragstart', 96)
    fireEvent.scroll(list, { target: { scrollLeft: 163 * 500 } })
    dragAt(list, 'dragover', 120)
    expect(source.parentElement!.style.transform).toBe(`translateX(${163 * 500}px)`)
    fireEvent.dragEnd(source)
    expect(source.parentElement!.style.transform).toBe('')
    expect(drop).not.toHaveBeenCalled()
  })

  it('scrolls toward the left edge and places a later tab before the target on release', async () => {
    const { drop } = setup(1000)
    const list = screen.getByRole('tablist')
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 0, 480, 30))
    fireEvent.scroll(list, { target: { scrollLeft: 163 * 500 + 8 } })
    const source = screen.getByRole('tab', { name: '会话502' })
    const target = screen.getByRole('tab', { name: '会话500' })
    vi.spyOn(source.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(334, 0, 160, 30))
    dragAt(source, 'dragstart', 360)
    dragAt(target, 'dragover', 18)
    expect(list.scrollLeft).toBe(163 * 500)
    expect(target.parentElement!.style.transform).toBe('translateX(163px)')
    expect(source.parentElement!.style.transform).toBe('translateX(-326px)')
    await act(async () => { dragAt(target, 'drop', 18) })
    expect(drop).toHaveBeenCalledExactlyOnceWith(500)
    expect(source.getAttribute('aria-posinset')).toBe('501')
    expect(source.parentElement!.style.transform).toBe('')
  })

  it('anchors the native tab image at the grab point and settles only on cancel', async () => {
    const { drop } = setup(3)
    const bar = screen.getByRole('tablist').closest('.workspace-tabs')!
    const list = screen.getByRole('tablist')
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 400, 30))
    const tabs = screen.getAllByRole('tab').map(el => el.parentElement!)
    tabs.forEach((el, i) => Object.defineProperties(el, {
      offsetLeft: { value: [0, 120, 240][i] }, offsetWidth: { value: [116, 116, 116][i] },
    }))

    const setDragImage = vi.fn()
    vi.spyOn(tabs[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 3, 116, 30))
    const startEvent = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 34, clientY: 12 })
    Object.defineProperty(startEvent, 'dataTransfer', { value: { setDragImage } })
    fireEvent(first(), startEvent)
    expect(setDragImage).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLElement), 24, 9)
    const image = setDragImage.mock.calls[0][0] as HTMLElement
    expect(image.querySelector('[role=tab]')?.textContent).toBe('会话0')
    expect(image.querySelector('[id]')).toBeNull()
    expect(image.style.width).toBe('116px')
    expect(image.style.height).toBe('30px')
    expect(bar.className).toContain('is-dragging-tab')
    expect(tabs[0].className).toContain('is-drag-source')
    expect(bar.querySelector('.tab-drop-before, .workspace-tab-dropzone')).toBeNull()

    // Displace tab 1 then cancel via dragEnd -> enters is-settling so tabs glide home
    dragAt(tabs[1], 'dragover', 200)
    expect(bar.className).toContain('is-reordering')
    expect(tabs[1].style.transform).toBe('translateX(-119px)')
    fireEvent.dragEnd(first())
    expect(bar.className).not.toContain('is-reordering')
    expect(bar.className).toContain('is-settling')
    expect(tabs[1].style.transform).toBe('')
    expect(drop).not.toHaveBeenCalled()

    // Drag again and drop -> commits cleanly without is-settling bounce
    dragAt(first(), 'dragstart', 34)
    dragAt(tabs[1], 'dragover', 200)
    await act(async () => { dragAt(tabs[1], 'drop', 200) })
    fireEvent.dragEnd(first())
    expect(drop).toHaveBeenCalledExactlyOnceWith(1)
    expect(bar.className).not.toContain('is-settling')
  })

  it('keeps IME composition safe, avoids double-submit on Enter+blur, and preserves external drop targets', () => {
    const { rename } = setup(2)
    fireEvent.doubleClick(first())
    expect(first().parentElement!.className).toContain('is-renaming')
    const el = input()
    fireEvent.compositionStart(el)
    fireEvent.change(el, { target: { value: '自定义标签' } })
    fireEvent.keyDown(el, { key: 'Enter' })
    expect(rename).not.toHaveBeenCalled()
    fireEvent.compositionEnd(el)
    fireEvent.keyDown(el, { key: 'Enter' })
    fireEvent.blur(el)
    expect(rename).toHaveBeenCalledExactlyOnceWith('0', '自定义标签')
    expect(first().parentElement!.className).not.toContain('is-renaming')

    // External drag (rail-session) shows drop-before indicator and + 新标签 dropzone
    const setTabDropIndex = vi.fn()
    const onTabBarDrop = vi.fn()
    const workspace: WorkspaceState = {
      activeTabId: 'a',
      tabs: [
        { id: 'a', focusedPaneId: 'pa', root: { type: 'pane', id: 'pa', resource: { kind: 'session', sessionId: 'A' } } },
        { id: 'b', focusedPaneId: 'pb', root: { type: 'pane', id: 'pb', resource: { kind: 'session', sessionId: 'B' } } },
      ],
    }
    render(
      <WorkspaceTabBar
        workspace={workspace}
        activeTabId="a"
        activeDrag={{ kind: 'rail-session', sessionId: 'S1' }}
        tabDropIndex={1}
        setTabDropIndex={setTabDropIndex}
        title={r => r.kind === 'session' ? r.sessionId : ''}
        remoteViewList={[]}
        onActivateTab={vi.fn()}
        onLockTab={vi.fn()}
        onRenameTab={vi.fn()}
        onReorderTabs={vi.fn()}
        onRequestLayoutClose={vi.fn()}
        onOpen={vi.fn()}
        onStartWorkspaceDrag={vi.fn()}
        onEndWorkspaceDrag={vi.fn()}
        onTabBarDrop={onTabBarDrop}
        onOpenMobileRail={vi.fn()}
        onFocusRemoteView={vi.fn()}
        onRequestCloseRemoteView={vi.fn()}
      />,
    )
    const tabB = screen.getByRole('tab', { name: 'B' }).parentElement!
    expect(tabB.className).toContain('tab-drop-before')
    const dropzone = screen.getByLabelText('拖放到此处作为新标签打开')
    dragAt(dropzone, 'drop', 300)
    expect(onTabBarDrop).toHaveBeenCalledWith(expect.anything(), 2)
  })
})
