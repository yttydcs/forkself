import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import builtinHarnessPlugins from './builtin-harness-plugins.json'
import { SystemPluginsPanel } from './system-plugins-panel'

vi.mock('./plugin-catalog', async importOriginal => {
  const catalog = await importOriginal<typeof import('./plugin-catalog')>()
  const { Workflow } = await import('lucide-react')
  return {
    ...catalog,
    builtinPluginGroups: [
      ...catalog.builtinPluginGroups,
      { id: 'empty', name: '尚未接入', entries: [] },
      { id: 'automation', name: '自动化', entries: [
        { id: 'web', name: '网页触发器', icon: Workflow, description: '接收指定事件' },
      ] },
    ],
  }
})

afterEach(cleanup)

it('keeps type-specific details scoped to their group and searches across plugin types', () => {
  render(<SystemPluginsPanel onOpenNavigation={vi.fn()} />)
  expect(screen.queryByText('尚未接入')).toBeNull()
  const automation = within(screen.getByRole('region', { name: '自动化' }))
  expect(automation.queryByText('标注方式')).toBeNull()
  expect(automation.getByText('接收指定事件')).toBeTruthy()
  const search = screen.getByLabelText('搜索插件')
  fireEvent.change(search, { target: { value: '网页' } })
  expect(screen.getAllByRole('group')).toHaveLength(2)
  fireEvent.change(search, { target: { value: '自动化' } })
  expect(screen.getByText('网页触发器')).toBeTruthy()
  expect(screen.queryByText('文件预览')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
  expect(screen.getByRole('region', { name: '文件预览' })).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Harness' })).toBeTruthy()
  expect(screen.queryByText('尚未接入')).toBeNull()
})

it('lists the built-in adapters without implying local installation or preview support', () => {
  render(<SystemPluginsPanel onOpenNavigation={vi.fn()} />)
  const harnesses = within(screen.getByRole('region', { name: 'Harness' }))
  expect(harnesses.getByText('内置 · 按设备检测')).toBeTruthy()
  expect(harnesses.queryByText(/已安装|标注方式/)).toBeNull()
  expect(harnesses.getAllByRole('group')).toHaveLength(builtinHarnessPlugins.length)
  for (const { name, command } of builtinHarnessPlugins) {
    const card = harnesses.getByRole('group', { name })
    expect(card.textContent).toContain(command)
    expect(card.querySelector('[data-harness-icon]')).toBeTruthy()
  }
  const codex = harnesses.getByRole('group', { name: 'Codex' })
  expect(codex.querySelector('[data-harness-icon="codex"]')).toBeTruthy()
  expect(codex.textContent).toContain('Skill、MCP')
  const claude = harnesses.getByRole('group', { name: 'Claude ACP' })
  expect(claude.textContent).toContain('Skill')
  expect(claude.textContent).not.toContain('MCP')
  expect(within(screen.getByRole('region', { name: '文件预览' })).queryByText('原生同步')).toBeNull()
})

it('searches harness adapters by type, protocol, command and sync capability', () => {
  render(<SystemPluginsPanel onOpenNavigation={vi.fn()} />)
  const search = screen.getByLabelText('搜索插件')
  function matches(value: string) {
    fireEvent.change(search, { target: { value } })
    return screen.getAllByRole('group').map(card => card.getAttribute('aria-label'))
  }
  expect(matches('harness')).toEqual(builtinHarnessPlugins.map(item => item.name))
  expect(matches(' ACP ')).toEqual(builtinHarnessPlugins.filter(item => item.protocol === 'acp').map(item => item.name))
  expect(matches('agy')).toEqual(['Antigravity CLI'])
  expect(matches('pi-rpc')).toEqual(['Pi'])
  expect(matches('codex app server')).toEqual(['Codex'])
  expect(matches('skill')).toEqual(builtinHarnessPlugins.filter(item => item.skillSync).map(item => item.name))
  expect(matches('mcp')).toEqual(builtinHarnessPlugins.filter(item => item.mcpSync).map(item => item.name))
})
