import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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
  expect(screen.getAllByRole('region')).toHaveLength(2)
})
