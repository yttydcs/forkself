import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConfigurationCollapsedRail, ConfigurationTree } from './configuration-tree'
import type { ConfigurationTreeSelection } from './configuration-tree'
import type { Configuration, ConfigurationCategory } from './resource-contract'

const entry: Configuration = { id: 'review', name: 'Review skill', kind: 'skill', filename: 'SKILL.md', size: 20, version: 1, createdAt: 'now', updatedAt: 'now' }
function Harness({ onSelect = () => {}, includeSystem = false, disabled = false }: { onSelect?: (value: ConfigurationTreeSelection) => void; includeSystem?: boolean; disabled?: boolean }) {
  const [selection, setSelection] = useState<ConfigurationTreeSelection>({ kind: 'category', category: 'skill' })
  const [expanded, setExpanded] = useState<ReadonlySet<ConfigurationCategory>>(() => new Set())
  const [filter, setFilter] = useState('')
  return <ConfigurationTree entries={[entry]} selection={selection} filter={filter} onFilterChange={setFilter} expanded={expanded} includeSystem={includeSystem} pluginTypeNames={['文件预览', '自动化']} disabled={disabled} onExpandedChange={(category, open) => setExpanded(current => { const next = new Set(current); if (open) next.add(category); else next.delete(category); return next })} onSelect={value => { setSelection(value); onSelect(value) }} />
}
describe('one configuration tree', () => {
  it('collapses the Harness 配置 container without selecting it', () => {
    const onSelect = vi.fn()
    render(<Harness onSelect={onSelect} />)
    const group = screen.getByRole('treeitem', { name: 'Harness 配置', expanded: true })
    fireEvent.click(group)
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(group.getAttribute('aria-selected')).not.toBe('true')
    expect(screen.queryByRole('treeitem', { name: 'Skill' })).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('owns its child group under Harness 配置 without putting resource names into accessible names', () => {
    render(<Harness />)
    const harnessGroup = screen.getByRole('treeitem', { name: 'Harness 配置' })
    expect(harnessGroup.getAttribute('aria-level')).toBe('1')
    expect(screen.getByRole('treeitem', { name: '专用配置' }).getAttribute('aria-level')).toBe('2')
    const root = screen.getByRole('treeitem', { name: 'Skill' })
    fireEvent.click(root)
    const group = document.getElementById(root.getAttribute('aria-owns')!)
    expect(group?.getAttribute('role')).toBe('group')
    expect(group?.contains(screen.getByRole('treeitem', { name: entry.name }))).toBe(true)
    expect(screen.getByRole('treeitem', { name: 'Skill' }).getAttribute('aria-level')).toBe('2')
  })
  it('supports arrow, Home, End and activation keys across Harness 配置, categories and children', () => {
    const select = vi.fn()
    render(<Harness onSelect={select} />)
    const harnessGroup = screen.getByRole('treeitem', { name: 'Harness 配置' })
    const root = screen.getByRole('treeitem', { name: 'Skill' })
    root.focus()
    fireEvent.keyDown(root, { key: 'ArrowRight' })
    fireEvent.keyDown(root, { key: 'ArrowRight' })
    const child = screen.getByRole('treeitem', { name: entry.name })
    expect(document.activeElement).toBe(child)
    fireEvent.keyDown(child, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith({ kind: 'configuration', category: 'skill', id: entry.id })
    fireEvent.keyDown(child, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(root)
    fireEvent.keyDown(root, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('treeitem', { name: '订阅账号' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(harnessGroup)
    fireEvent.keyDown(harnessGroup, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(root)
    fireEvent.keyDown(root, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(child)
  })
  it('temporarily opens matching branches during search and restores their collapsed state', () => {
    render(<Harness />)
    expect(screen.queryByRole('treeitem', { name: entry.name })).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索配置'), { target: { value: 'review' } })
    expect(screen.getByRole('treeitem', { name: entry.name })).toBeTruthy()
    expect(screen.queryByRole('treeitem', { name: 'MCP' })).toBeNull()
    fireEvent.keyDown(screen.getByLabelText('搜索配置'), { key: 'Escape' })
    expect(screen.queryByRole('treeitem', { name: entry.name })).toBeNull()
    expect(screen.getByRole('treeitem', { name: 'MCP' })).toBeTruthy()
  })
  it('matches subscription and native account search terms and updates focus when selecting subscriptions', () => {
    const select = vi.fn()
    render(<Harness onSelect={select} />)
    const search = screen.getByLabelText('搜索配置')
    for (const term of ['订阅账号', '原生账号', '账号']) {
      fireEvent.change(search, { target: { value: term } })
      expect(screen.getByRole('treeitem', { name: '订阅账号' })).toBeTruthy()
    }
    fireEvent.change(search, { target: { value: '' } })
    const subscriptions = screen.getByRole('treeitem', { name: '订阅账号' })
    fireEvent.click(subscriptions)
    expect(select).toHaveBeenCalledWith({ kind: 'subscriptions' })
    expect(subscriptions.tabIndex).toBe(0)
  })
  it('keeps disclosure toggles outside the treeitem button and toggles expansion independently', () => {
    const select = vi.fn()
    render(<Harness onSelect={select} />)
    const root = screen.getByRole('treeitem', { name: 'Skill' })
    const disclosure = screen.getByRole('button', { name: '展开Skill' })
    expect(root.contains(disclosure)).toBe(false)
    fireEvent.click(disclosure)
    expect(screen.getByRole('treeitem', { name: entry.name })).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '收起Skill' }))
    expect(screen.queryByRole('treeitem', { name: entry.name })).toBeNull()
  })
  it('shows 系统设置 and 插件 as separate admin pages in keyboard order', () => {
    const select = vi.fn()
    const { rerender } = render(<Harness onSelect={select} includeSystem={false} />)
    expect(screen.queryByRole('treeitem', { name: '系统设置' })).toBeNull()
    expect(screen.queryByRole('treeitem', { name: '插件' })).toBeNull()

    rerender(<Harness onSelect={select} includeSystem />)
    const system = screen.getByRole('treeitem', { name: '系统设置' })
    const plugins = screen.getByRole('treeitem', { name: '插件' })
    expect(plugins.getAttribute('aria-level')).toBe('1')
    fireEvent.click(system)
    expect(select).toHaveBeenCalledWith({ kind: 'system' })
    fireEvent.keyDown(system, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(plugins)
    fireEvent.keyDown(plugins, { key: 'Enter' })
    expect(select).toHaveBeenLastCalledWith({ kind: 'plugins' })
    expect(system.getAttribute('aria-selected')).toBe('false')
    expect(plugins.getAttribute('aria-selected')).toBe('true')

    rerender(<Harness onSelect={select} includeSystem disabled />)
    expect(plugins.hasAttribute('disabled')).toBe(true)
  })

  it('filters system settings and plugins independently without exposing admin results', () => {
    const { rerender } = render(<Harness includeSystem />)
    const search = screen.getByLabelText('搜索配置')
    for (const term of ['系统设置', 'ota', '版本']) {
      fireEvent.change(search, { target: { value: term } })
      expect(screen.getByRole('treeitem', { name: '系统设置' })).toBeTruthy()
      expect(screen.queryByRole('treeitem', { name: '插件' })).toBeNull()
    }
    for (const term of ['插件', '预览', '文件预览', '自动化插件', 'plugin', ' Plugins ']) {
      fireEvent.change(search, { target: { value: term } })
      expect(screen.getByRole('treeitem', { name: '插件' })).toBeTruthy()
      expect(screen.queryByRole('treeitem', { name: '系统设置' })).toBeNull()
      expect(screen.queryByText('没有匹配的配置。')).toBeNull()
    }
    rerender(<Harness />)
    expect(screen.queryByRole('treeitem', { name: '插件' })).toBeNull()
    expect(screen.getByText('没有匹配的配置。')).toBeTruthy()
  })
})

describe('collapsed configuration rail', () => {
  it('marks the selected category and handles category selection and expand-search', () => {
    const onSelect = vi.fn()
    const onExpandSearch = vi.fn()
    render(<ConfigurationCollapsedRail selection={{ kind: 'configuration', category: 'skill', id: entry.id }} onSelect={onSelect} onExpandSearch={onExpandSearch} />)

    expect(screen.getByRole('button', { name: 'Skill' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('button', { name: '系统设置' })).toBeNull()
    expect(screen.queryByRole('button', { name: '插件' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'MCP' }))
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ kind: 'category', category: 'mcp' })
    fireEvent.click(screen.getByRole('button', { name: '展开并搜索配置' }))
    expect(onExpandSearch).toHaveBeenCalledOnce()
  })

  it('shows and selects the two admin pages separately in the collapsed rail', () => {
    const onSelect = vi.fn()
    const { rerender } = render(<ConfigurationCollapsedRail selection={{ kind: 'system' }} onSelect={onSelect} includeSystem />)
    const button = screen.getByRole('button', { name: '系统设置' })
    expect(button.getAttribute('aria-current')).toBe('page')
    fireEvent.click(button)
    expect(onSelect).toHaveBeenCalledWith({ kind: 'system' })
    const plugins = screen.getByRole('button', { name: '插件' })
    expect(plugins.getAttribute('aria-current')).toBeNull()
    fireEvent.click(plugins)
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'plugins' })
    rerender(<ConfigurationCollapsedRail selection={{ kind: 'plugins' }} onSelect={onSelect} includeSystem disabled />)
    expect(plugins.getAttribute('aria-current')).toBe('page')
    expect(button.getAttribute('aria-current')).toBeNull()
    expect(plugins.hasAttribute('disabled')).toBe(true)
  })
})
