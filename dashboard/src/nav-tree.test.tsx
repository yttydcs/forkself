import { useState } from 'react'
import type { MouseEvent } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NavTree, NavTreeItem } from './nav-tree'

describe('NavTree', () => {
  it('keeps selection and expansion on separate click targets', () => {
    const select = vi.fn()
    const toggle = vi.fn()
    render(
      <NavTree label="资源">
        <NavTreeItem label="项目" selected onSelect={select} expandable onToggle={toggle} />
      </NavTree>,
    )

    const main = screen.getByRole('button', { name: '项目' })
    const twistie = screen.getByRole('button', { name: '展开 项目' })
    expect(main.getAttribute('aria-current')).toBe('page')
    expect(main.hasAttribute('aria-expanded')).toBe(false)
    expect(twistie.tabIndex).toBe(0)

    fireEvent.click(twistie)
    expect(toggle).toHaveBeenCalledOnce()
    expect(select).not.toHaveBeenCalled()

    fireEvent.click(main)
    expect(select).toHaveBeenCalledOnce()
    expect(toggle).toHaveBeenCalledOnce()

    fireEvent.doubleClick(main)
    expect(toggle).toHaveBeenCalledTimes(2)
  })

  it('puts the group toggle on the main button without marking it as the current page', () => {
    const toggle = vi.fn()
    const { container } = render(
      <NavTree label="资源">
        <NavTreeItem label="目录" selected expandable expanded onToggle={toggle}>
          <NavTreeItem label="条目" onSelect={vi.fn()} />
        </NavTreeItem>
      </NavTree>,
    )

    const main = screen.getByRole('button', { name: '目录' })
    expect(main.getAttribute('aria-expanded')).toBe('true')
    expect(main.querySelector('span.nav-tree-twistie.is-decorative')).toBeTruthy()
    expect(container.querySelector('button.nav-tree-twistie, [aria-current="page"]')).toBeNull()
    fireEvent.click(main)
    expect(toggle).toHaveBeenCalledOnce()
  })

  it('supports a standalone item with nested content and no hover tooltip or native title', () => {
    const select = vi.fn()
    const toggle = vi.fn()
    const { container } = render(
      <NavTreeItem label="分支" onSelect={select} expandable expanded onToggle={toggle}>
        <NavTreeItem label="子项" onSelect={vi.fn()} />
      </NavTreeItem>,
    )

    const main = screen.getByRole('button', { name: '分支' })
    expect(main.getAttribute('data-tooltip')).toBeNull()
    expect(main.getAttribute('title')).toBeNull()
    fireEvent.mouseEnter(main)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.getByRole('button', { name: '子项' })).toBeTruthy()
    expect(container.querySelector('[title], [data-tooltip]')).toBeNull()
    fireEvent.click(main)
    fireEvent.click(screen.getByRole('button', { name: '收起 分支' }))
    expect(select).toHaveBeenCalledOnce()
    expect(toggle).toHaveBeenCalledOnce()
  })

  it('merges icon and expand chevron into one shared hover-swap slot for expandable rows while keeping leaf icons static', () => {
    const select = vi.fn()
    const toggle = vi.fn()
    const onContextMenu = vi.fn((event: MouseEvent) => event.preventDefault())
    const { container } = render(
      <NavTree label="资源">
        <NavTreeItem
          label="项目"
          icon={<span data-testid="project-icon" />}
          onSelect={select}
          onContextMenu={onContextMenu}
          expandable
          expanded
          onToggle={toggle}
        >
          <NavTreeItem label="叶子会话" icon={<span data-testid="leaf-icon" />} onSelect={vi.fn()} />
        </NavTreeItem>
        <NavTreeItem
          label="分组"
          icon={<span data-testid="group-icon" />}
          expandable
          onToggle={vi.fn()}
        />
      </NavTree>,
    )

    const rows = [...container.querySelectorAll('.nav-tree-row')]
    const [projectRow, leafRow, groupRow] = rows

    // Split-hotspot expandable row places icon and chevron inside the single twistie button
    const projectTwistie = projectRow.querySelector('button.nav-tree-twistie.has-icon-swap.can-swap')!
    expect(projectTwistie).toBeTruthy()
    expect(projectTwistie.querySelector('.nav-tree-slot-icon [data-testid="project-icon"]')).toBeTruthy()
    expect(projectTwistie.querySelector('.nav-tree-slot-chevron svg')).toBeTruthy()
    expect(projectRow.querySelector('.nav-tree-main .nav-tree-icon')).toBeNull()

    // Non-expandable leaf keeps its icon directly in main without an empty twistie spacer
    expect(leafRow.querySelector('.nav-tree-twistie')).toBeNull()
    expect(leafRow.querySelector('.nav-tree-main .nav-tree-icon [data-testid="leaf-icon"]')).toBeTruthy()

    // Full-toggle expandable row places icon and chevron inside the decorative twistie slot
    const groupSlot = groupRow.querySelector('.nav-tree-main span.nav-tree-twistie.is-decorative.has-icon-swap.can-swap')!
    expect(groupSlot).toBeTruthy()
    expect(groupSlot.querySelector('.nav-tree-slot-icon [data-testid="group-icon"]')).toBeTruthy()
    expect(groupSlot.querySelector('.nav-tree-slot-chevron svg')).toBeTruthy()

    // Right-clicking the row triggers onContextMenu without bubbling from nested leaf rows
    fireEvent.contextMenu(leafRow)
    expect(onContextMenu).not.toHaveBeenCalled()
    fireEvent.contextMenu(projectRow)
    expect(onContextMenu).toHaveBeenCalledOnce()
  })

  it.each(['navigation', 'tree'] as const)('navigates and activates items by keyboard in %s mode', (semantics) => {
    const select = vi.fn()
    function Example() {
      const [expanded, setExpanded] = useState(false)
      return (
        <NavTree label="资源" semantics={semantics}>
          <NavTreeItem label="分支" expandable expanded={expanded} onToggle={() => setExpanded(value => !value)}>
            <NavTreeItem label="子项" onSelect={select} />
          </NavTreeItem>
          <NavTreeItem label="末项" onSelect={select} />
        </NavTree>
      )
    }
    const { container } = render(<Example />)
    const role = semantics === 'tree' ? 'treeitem' : 'button'
    const branch = screen.getByRole(role, { name: '分支' })
    const last = screen.getByRole(role, { name: '末项' })

    if (semantics === 'tree') {
      expect(screen.getByRole('tree', { name: '资源' })).toBeTruthy()
      expect(last.tabIndex).toBe(-1)
    }
    expect(branch.tabIndex).toBe(0)
    branch.focus()
    fireEvent.keyDown(branch, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(branch)
    fireEvent.keyDown(branch, { key: 'End' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'Home' })
    expect(document.activeElement).toBe(branch)

    fireEvent.keyDown(branch, { key: 'ArrowRight' })
    expect(branch.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(branch)
    const child = screen.getByRole(role, { name: '子项' })
    fireEvent.keyDown(branch, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(child)
    if (semantics === 'tree') {
      expect(branch.tabIndex).toBe(-1)
      expect(child.tabIndex).toBe(0)
      expect(child.getAttribute('aria-level')).toBe('2')
      expect(branch.getAttribute('aria-owns')).toBe(screen.getByRole('group').id)
    }
    fireEvent.keyDown(child, { key: 'Enter' })
    expect(select).toHaveBeenCalledOnce()
    fireEvent.keyDown(child, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(branch)
    fireEvent.keyDown(branch, { key: 'ArrowLeft' })
    expect(branch.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole(role, { name: '子项' })).toBeNull()

    fireEvent.keyDown(branch, { key: ' ' })
    expect(branch.getAttribute('aria-expanded')).toBe('true')
    expect(select).toHaveBeenCalledOnce()
    if (semantics === 'tree') {
      fireEvent.keyDown(branch, { key: 'End' })
      fireEvent.keyDown(last, { key: ' ' })
      expect(select).toHaveBeenCalledTimes(2)
    }
    expect(container.querySelector('[title]')).toBeNull()
  })
})
