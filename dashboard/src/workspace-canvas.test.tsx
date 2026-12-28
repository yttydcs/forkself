import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceCanvas } from './workspace-canvas'
import { activeWorkspace, createWorkspaceState, openResource, panesOf, splitPane } from './workspace-state'

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1 }
}

afterEach(() => vi.unstubAllGlobals())

it('hides actions that would remove the only pane of a locked tab', () => {
  const tab = activeWorkspace(createWorkspaceState())
  render(<WorkspaceCanvas
    workspace={{ ...tab, locked: true }} title={() => '主面板'} render={(_, actions) => actions}
    onClose={vi.fn()} onFocus={vi.fn()} onSplit={vi.fn()} onResize={vi.fn()} onCombineIntoAdjacentTab={vi.fn()}
  />)
  fireEvent.click(screen.getByRole('button', { name: '主面板 面板布局' }))
  expect(screen.queryByRole('menuitem', { name: '关闭面板 主面板' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: /并入相邻标签/ })).toBeNull()
  expect(screen.getByRole('menuitem', { name: '在 主面板 下方拆分' })).toBeTruthy()
})

function setup() {
  vi.stubGlobal('PointerEvent', TestPointerEvent)
  const initial = createWorkspaceState()
  const state = splitPane(initial, panesOf(activeWorkspace(initial).root)[0].id, 'horizontal')
  const resize = vi.fn()
  const focus = vi.fn()
  const close = vi.fn()
  const split = vi.fn()
  const view = render(<WorkspaceCanvas workspace={activeWorkspace(state)} title={() => '工作台总览'} render={(_pane, actions, _isSplit, dragHandle) => <div>{dragHandle}{actions}内容</div>} onFocus={focus} onClose={close} onSplit={split} onResize={resize} />)
  const splitContainer = view.container.querySelector('.workspace-split')!
  vi.spyOn(splitContainer, 'getBoundingClientRect').mockReturnValue({ width: 1001, height: 600, x: 0, y: 0, top: 0, left: 0, right: 1001, bottom: 600, toJSON() {} })
  const separator = screen.getByRole('separator')
  vi.spyOn(separator, 'getBoundingClientRect').mockReturnValue({ width: 1, height: 600, x: 500, y: 0, top: 0, left: 500, right: 501, bottom: 600, toJSON() {} })
  return { resize, focus, close, splitPane: split, separator, workspace: activeWorkspace(state), view }
}

describe('workspace split interactions', () => {
  it('uses the measured vertical divider extent while keeping keyboard and pointer cancellation available', () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent)
    const initial = createWorkspaceState(), state = splitPane(initial, panesOf(activeWorkspace(initial).root)[0].id, 'vertical'), resize = vi.fn()
    const view = render(<WorkspaceCanvas workspace={activeWorkspace(state)} title={() => '面板'} render={() => '内容'} onFocus={vi.fn()} onClose={vi.fn()} onSplit={vi.fn()} onResize={resize} />)
    const bounds = { width: 900, height: 601, x: 0, y: 0, top: 0, left: 0, right: 900, bottom: 601, toJSON() {} }, separator = screen.getByRole('separator')
    vi.spyOn(view.container.querySelector('.workspace-split')!, 'getBoundingClientRect').mockReturnValue(bounds)
    vi.spyOn(separator, 'getBoundingClientRect').mockReturnValue({ ...bounds, height: 1 })
    fireEvent.pointerDown(separator, { pointerId: 1, clientY: 300, button: 0 }); fireEvent.pointerUp(window, { pointerId: 1, clientY: 450 })
    expect(resize).toHaveBeenCalledExactlyOnceWith(activeWorkspace(state).root!.id, .75)
    fireEvent.keyDown(separator, { key: 'ArrowDown' }); expect(resize).toHaveBeenLastCalledWith(activeWorkspace(state).root!.id, .525)
  })
  it.each([{ kind: 'new' }, { kind: 'project', projectId: 'p1' }, { kind: 'session', sessionId: 's1' }, { kind: 'terminal', sessionId: 'remote' }, { kind: 'kubernetes-logs', sessionId: 'logs' }, { kind: 'kubernetes', deviceId: 'cluster' }] as const)('passes leading drag handle and trailing layout controls into the single integrated header for split $kind panes', resource => {
    const initial = openResource(createWorkspaceState(), resource), state = splitPane(initial, panesOf(activeWorkspace(initial).root)[0].id, 'horizontal'), detach = vi.fn(), close = vi.fn(), drag = vi.fn(), focus = vi.fn()
    const view = render(<WorkspaceCanvas workspace={activeWorkspace(state)} title={() => '远程资源'} render={(_pane, actions, _isSplit, dragHandle) => <header className="remote-pane-header"><span data-testid="leading">{dragHandle}</span>资源标题<span data-testid="trailing">{actions}</span></header>} onFocus={focus} onClose={close} onSplit={vi.fn()} onResize={vi.fn()} onPaneDragStart={drag} onDetachPane={detach} onSwapWithSibling={vi.fn()} />)
    expect(view.container.querySelector('.workspace-pane-header')).toBeNull(); expect(view.container.querySelectorAll('.remote-pane-header')).toHaveLength(2)
    const firstPane = panesOf(activeWorkspace(state).root)[0], header = view.container.querySelector('.remote-pane-header') as HTMLElement
    const leading = within(header).getByTestId('leading'), trailing = within(header).getByTestId('trailing')
    expect(leading.querySelector('.pane-focus-dot')).toBeTruthy()
    expect(within(trailing).queryByRole('button', { name: '拖动面板 远程资源' })).toBeNull()
    fireEvent.dragStart(within(leading).getByRole('button', { name: '拖动面板 远程资源' })); expect(drag).toHaveBeenCalledOnce()
    fireEvent.click(within(trailing).getByRole('button', { name: '远程资源 面板布局' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '将 远程资源 移为独立标签' })); expect(detach).toHaveBeenCalledExactlyOnceWith(firstPane.id)
    fireEvent.click(within(trailing).getByRole('button', { name: '关闭面板 远程资源' })); expect(close).toHaveBeenCalledExactlyOnceWith(firstPane.id)
    fireEvent.click(within(trailing).getByRole('button', { name: '远程资源 面板布局' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭面板 远程资源' })); expect(close).toHaveBeenCalledTimes(2)
  })
  it('previews the outer divider without rendering nested session panes on each pointer move', () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent)
    const initial = openResource(createWorkspaceState(), { kind: 'session', sessionId: 's1' })
    const first = panesOf(activeWorkspace(initial).root)[0].id
    const workspace = activeWorkspace(splitPane(splitPane(initial, first, 'horizontal'), first, 'vertical'))
    const resize = vi.fn()
    const renderPane = vi.fn((_pane, actions, _isSplit, handle) => <div>{handle}{actions}</div>)
    const view = render(
      <WorkspaceCanvas workspace={workspace} title={() => '对话'} render={renderPane}
        onFocus={vi.fn()} onClose={vi.fn()} onSplit={vi.fn()} onPaneDragStart={vi.fn()} onResize={resize} />,
    )
    const outer = view.container.querySelector('.workspace-split')!
    const separator = within(outer as HTMLElement).getAllByRole('separator').find(item => item.parentElement === outer)!
    vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1001, 600))
    vi.spyOn(separator, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 0, 1, 600))
    expect(renderPane).toHaveBeenCalledTimes(3)
    renderPane.mockClear()
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 500, button: 0 })
    for (const clientX of [550, 600, 650, 700]) fireEvent.pointerMove(window, { pointerId: 1, clientX })
    expect(separator.getAttribute('aria-valuenow')).toBe('70')
    expect(resize).not.toHaveBeenCalled()
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 750 })
    expect(resize).toHaveBeenCalledExactlyOnceWith(workspace.root!.id, .75)
    expect(renderPane).not.toHaveBeenCalled()
  })

  it('rolls back pointer cancellation and window blur without committing a resize', () => {
    const { resize, separator } = setup()
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 500, button: 0 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 750 })
    expect(separator.getAttribute('aria-valuenow')).toBe('75')
    fireEvent.pointerCancel(window, { pointerId: 1 })
    expect(separator.getAttribute('aria-valuenow')).toBe('50')
    expect(resize).not.toHaveBeenCalled()
    fireEvent.pointerDown(separator, { pointerId: 2, clientX: 500, button: 0 })
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 200 })
    fireEvent.blur(window)
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 200 })
    expect(separator.getAttribute('aria-valuenow')).toBe('50')
    expect(resize).not.toHaveBeenCalled()
  })

  it('commits pointer release once and exposes keyboard resize and mobile focus selection', () => {
    const { resize, focus, separator, workspace, view } = setup()
    expect(view.container.querySelector('.mobile-pane-picker select')).toBeNull()
    expect(screen.getByRole('region', { name: '工作区布局' })).toBeTruthy()
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 500, button: 0 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 800 })
    expect(resize).toHaveBeenCalledExactlyOnceWith(workspace.root!.id, .8)
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 900 })
    expect(separator.getAttribute('aria-valuenow')).toBe('50')
    fireEvent.keyDown(separator, { key: 'ArrowLeft', shiftKey: true })
    expect(resize).toHaveBeenLastCalledWith(workspace.root!.id, .4)
    const first = panesOf(workspace.root)[0]
    fireEvent.click(screen.getByRole('button', { name: /^当前面板\s/ }))
    fireEvent.click(screen.getByRole('option', { name: /^1\./ }))
    expect(focus).toHaveBeenLastCalledWith(first.id)
  })

  it('passes unified inline layout actions for single and split integrated panes, including direct split close button, and keeps fallback header title tooltip-based', () => {
    const single = createWorkspaceState()
    const singlePane = panesOf(activeWorkspace(single).root)[0]
    const onSplit = vi.fn()
    const onClose = vi.fn()
    const renderMock = vi.fn((_pane, actions, isSplit, dragHandle) => (
      <div data-testid="pane-body" data-split={String(Boolean(isSplit))}>
        {dragHandle}
        {actions}
        <span>内容</span>
      </div>
    ))

    const view = render(
      <WorkspaceCanvas
        workspace={activeWorkspace(single)}
        title={() => '主面板'}
        render={renderMock}
        onFocus={vi.fn()}
        onSplit={onSplit}
        onClose={onClose}
        onResize={vi.fn()}
      />,
    )

    expect(view.container.querySelector('.workspace-pane-header')).toBeNull()
    expect(screen.getByTestId('pane-body').getAttribute('data-split')).toBe('false')
    expect(screen.queryByRole('button', { name: '关闭面板 主面板' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '在 主面板 右侧拆分' }))
    expect(onSplit).toHaveBeenCalledExactlyOnceWith(singlePane.id, 'horizontal')

    fireEvent.click(screen.getByRole('button', { name: '主面板 面板布局' }))
    const menu = screen.getByRole('menu', { name: '主面板 面板布局' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: '在 主面板 下方拆分' }))
    expect(onSplit).toHaveBeenLastCalledWith(singlePane.id, 'vertical')

    fireEvent.click(screen.getByRole('button', { name: '主面板 面板布局' }))
    const closeItem = within(screen.getByRole('menu')).getByRole('menuitem', { name: '关闭面板 主面板' })
    expect(closeItem.textContent).toBe('关闭面板')
    fireEvent.click(closeItem)
    expect(onClose).toHaveBeenCalledExactlyOnceWith(singlePane.id)

    const splitState = splitPane(single, singlePane.id, 'horizontal')
    view.rerender(
      <WorkspaceCanvas
        workspace={activeWorkspace(splitState)}
        title={() => '主面板'}
        render={renderMock}
        onFocus={vi.fn()}
        onSplit={onSplit}
        onClose={onClose}
        onResize={vi.fn()}
      />,
    )
    expect(view.container.querySelectorAll('.workspace-pane-header')).toHaveLength(0)
    expect(screen.getAllByTestId('pane-body').every((node) => node.getAttribute('data-split') === 'true')).toBe(true)
    expect(screen.getAllByRole('button', { name: '在 主面板 右侧拆分' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '主面板 面板布局' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '关闭面板 主面板' })).toHaveLength(2)

    const fallbackSingle = openResource(createWorkspaceState(), { kind: 'machines' })
    const fallbackSplit = splitPane(fallbackSingle, panesOf(activeWorkspace(fallbackSingle).root)[0].id, 'horizontal')
    view.rerender(
      <WorkspaceCanvas
        workspace={activeWorkspace(fallbackSplit)}
        title={() => '机器总览'}
        render={renderMock}
        onFocus={vi.fn()}
        onSplit={onSplit}
        onClose={onClose}
        onResize={vi.fn()}
      />,
    )
    const fallbackHeaders = view.container.querySelectorAll('.workspace-pane-header')
    expect(fallbackHeaders).toHaveLength(2)
    expect(fallbackHeaders[0].querySelector('.workspace-pane-title')?.getAttribute('title')).toBeNull()
  })

  it('keeps mobile layout controls beside the picker and targets the currently focused pane', () => {
    const { focus, close, splitPane, workspace, resize, view } = setup()
    const picker = screen.getByRole('button', { name: /^当前面板\s/ }).closest('.mobile-pane-picker')!
    expect(picker.tagName).toBe('DIV')
    expect(picker.querySelector('label button')).toBeNull()
    const focusedId = workspace.focusedPaneId!
    fireEvent.click(within(picker as HTMLElement).getByRole('button', { name: '当前面板：在 工作台总览 右侧拆分' }))
    fireEvent.click(within(picker as HTMLElement).getByRole('button', { name: '当前面板：在 工作台总览 下方拆分' }))
    expect(splitPane.mock.calls).toEqual([[focusedId, 'horizontal'], [focusedId, 'vertical']])
    fireEvent.click(within(picker as HTMLElement).getByRole('button', { name: '当前面板：关闭面板 工作台总览' }))
    expect(close).toHaveBeenCalledExactlyOnceWith(focusedId)
    const first = panesOf(workspace.root)[0]
    fireEvent.click(screen.getByRole('button', { name: /^当前面板\s/ }))
    fireEvent.click(screen.getByRole('option', { name: /^1\./ }))
    expect(focus).toHaveBeenLastCalledWith(first.id)
    view.rerender(<WorkspaceCanvas workspace={{ ...workspace, focusedPaneId: first.id }} title={() => '工作台总览'} render={() => '内容'} onFocus={focus} onClose={close} onSplit={splitPane} onResize={resize} />)
    fireEvent.click(screen.getByRole('button', { name: '当前面板：关闭面板 工作台总览' }))
    expect(close).toHaveBeenLastCalledWith(first.id)
    expect(screen.getByRole('button', { name: '当前面板：关闭面板 工作台总览' }).getAttribute('data-tooltip')).toContain('不结束会话')
  })

  it('ignores drops on disabled center dock zones when dragging a multi-pane tab', () => {
    const initial = createWorkspaceState()
    const onPaneDrop = vi.fn()
    render(
      <WorkspaceCanvas
        workspace={activeWorkspace(initial)}
        title={() => '主面板'}
        render={() => '内容'}
        activeDrag={{ kind: 'tab', sourceTabId: 'other-tab', multiPaneTab: true }}
        onFocus={vi.fn()}
        onClose={vi.fn()}
        onSplit={vi.fn()}
        onResize={vi.fn()}
        onPaneDrop={onPaneDrop}
      />,
    )
    const disabledCenter = screen.getByRole('button', { name: '主面板 不支持多面板标签中心覆盖' }) as HTMLButtonElement
    expect(disabledCenter.disabled).toBe(true)
    fireEvent.drop(disabledCenter)
    expect(onPaneDrop).not.toHaveBeenCalled()
  })

  it('treats center and non-edge overlay area on chat panes as @ reference drop while keeping 4-way split zones and blocking self-reference', () => {
    const initial = createWorkspaceState()
    const newPane = panesOf(activeWorkspace(initial).root)[0]
    const onPaneDrop = vi.fn()
    const dt = { dropEffect: 'none' }
    const view = render(
      <WorkspaceCanvas
        workspace={activeWorkspace(initial)}
        title={() => '新建对话'}
        render={() => '内容'}
        activeDrag={{ kind: 'rail-session', sessionId: 'sess-other' }}
        onFocus={vi.fn()}
        onClose={vi.fn()}
        onSplit={vi.fn()}
        onResize={vi.fn()}
        onPaneDrop={onPaneDrop}
      />,
    )

    const refCenter = screen.getByRole('button', { name: '作为 @ 引用添加到 新建对话' }) as HTMLButtonElement
    expect(refCenter.disabled).toBe(false)
    expect(refCenter.textContent).toBe('@ 引用到当前对话')

    // Dropping anywhere on the outer overlay outside directional split buttons triggers center (@ reference)
    const overlay = screen.getByLabelText('新建对话 拖放分屏区域')
    fireEvent.dragOver(overlay, { dataTransfer: dt })
    expect(overlay.className).toContain('dock-preview-center')
    fireEvent.drop(overlay, { dataTransfer: dt })
    expect(onPaneDrop).toHaveBeenCalledExactlyOnceWith(expect.anything(), newPane.id, 'center')

    // Directional split zone still splits cleanly
    fireEvent.drop(screen.getByRole('button', { name: '在 新建对话 右侧分屏放置' }), { dataTransfer: dt })
    expect(onPaneDrop).toHaveBeenLastCalledWith(expect.anything(), newPane.id, 'right')

    // Dragging a session onto its own session pane disables @ self-reference
    const sessionState = openResource(createWorkspaceState(), { kind: 'session', sessionId: 'sess-self' })
    onPaneDrop.mockClear()
    view.rerender(
      <WorkspaceCanvas
        workspace={activeWorkspace(sessionState)}
        title={() => '当前会话'}
        render={() => '内容'}
        activeDrag={{ kind: 'rail-session', sessionId: 'sess-self' }}
        onFocus={vi.fn()}
        onClose={vi.fn()}
        onSplit={vi.fn()}
        onResize={vi.fn()}
        onPaneDrop={onPaneDrop}
      />,
    )
    const selfCenter = screen.getByRole('button', { name: '当前对话无需引用自身' }) as HTMLButtonElement
    expect(selfCenter.disabled).toBe(true)
    fireEvent.drop(screen.getByLabelText('当前会话 拖放分屏区域'), { dataTransfer: dt })
    expect(onPaneDrop).not.toHaveBeenCalled()
  })

  it('passes dragHandle separately as 4th argument for single-pane session views without duplicating it in inlineActions', () => {
    const state = openResource(createWorkspaceState(), { kind: 'session', sessionId: 's1' })
    const onPaneDragStart = vi.fn()
    render(
      <WorkspaceCanvas
        workspace={activeWorkspace(state)}
        title={() => '对话标题'}
        onPaneDragStart={onPaneDragStart}
        render={(_pane, actions, _isSplit, dragHandle) => (
          <div>
            <div data-testid="leading">{dragHandle}</div>
            <div data-testid="trailing">{actions}</div>
          </div>
        )}
        onFocus={vi.fn()}
        onClose={vi.fn()}
        onSplit={vi.fn()}
        onResize={vi.fn()}
      />,
    )
    const leading = screen.getByTestId('leading')
    const trailing = screen.getByTestId('trailing')
    const dragBtn = within(leading).getByRole('button', { name: '拖动面板 对话标题' })
    expect(within(trailing).queryByRole('button', { name: '拖动面板 对话标题' })).toBeNull()
    fireEvent.dragStart(dragBtn)
    expect(onPaneDragStart).toHaveBeenCalledOnce()
  })

  it('describes which pane is focused independently of its colored dot', () => {
    const { workspace } = setup()
    for (const pane of panesOf(workspace.root)) {
      const article = document.getElementById(`workspace-${pane.id}`)!
      const description = document.getElementById(article.getAttribute('aria-describedby')!)
      expect(description?.textContent).toBe(pane.id === workspace.focusedPaneId ? '当前聚焦面板' : '非当前聚焦面板')
      expect(article.querySelector('.pane-focus-dot')?.getAttribute('aria-hidden')).toBe('true')
    }
  })
})
