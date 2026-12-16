import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PrimaryNavigation, primarySections } from './primary-navigation'
import { ScriptsWorkspace } from './scripts-workspace'
import type { Project } from './types'

const projects: Project[] = [
  { id: 'proj_1', name: '自动化平台', ownerId: 'u1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', myRole: 'owner' },
]

describe('PrimaryNavigation and ScriptsWorkspace', () => {
  it('renders the 6-item primary navigation in exact Phase 1 order without standalone 资产 and exposes scriptsDirty', () => {
    expect(primarySections.map((item) => [item.id, item.label])).toEqual([
      ['workspace', '工作区'],
      ['scripts', '脚本'],
      ['information', '信息'],
      ['configuration', '配置'],
      ['devices', '设备'],
      ['account', '账户'],
    ])

    const onSelect = vi.fn()
    render(<PrimaryNavigation section="scripts" scriptsDirty onSelect={onSelect} />)
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    const buttons = nav.getAllByRole('button')
    expect(buttons.map((btn) => btn.getAttribute('aria-label'))).toEqual(['工作区', '脚本', '信息', '配置', '设备', '账户'])
    expect(nav.queryByRole('button', { name: '资产' })).toBeNull()

    const scriptsBtn = nav.getByRole('button', { name: '脚本' })
    expect(scriptsBtn.getAttribute('aria-current')).toBe('page')
    expect(scriptsBtn.getAttribute('aria-describedby')).toBeTruthy()
    expect(scriptsBtn.textContent).toContain('有未保存的脚本编辑')

    // Keyboard navigation works across the updated items
    scriptsBtn.focus()
    fireEvent.keyDown(scriptsBtn, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(nav.getByRole('button', { name: '信息' }))

    fireEvent.click(nav.getByRole('button', { name: '信息' }))
    expect(onSelect).toHaveBeenCalledWith('information')
  })

  it('renders ScriptsWorkspace shell with 个人脚本 / 项目脚本 navigation, project filter, collapsed rail and centered empty state', () => {
    render(<ScriptsWorkspace active projects={projects} />)
    const nav = within(screen.getByRole('complementary', { name: '脚本导航' }))
    expect(nav.getByRole('button', { name: '个人脚本' })).toBeTruthy()
    expect(nav.getByRole('button', { name: /^项目脚本/ })).toBeTruthy()
    expect(nav.getByRole('button', { name: '自动化平台' })).toBeTruthy()

    expect(screen.getByRole('heading', { level: 1, name: '个人脚本' })).toBeTruthy()
    expect(screen.getByText('把常用的巡检、构建或定时任务写成脚本，随时一键运行或按计划自动执行。')).toBeTruthy()

    fireEvent.click(nav.getByRole('button', { name: '自动化平台' }))
    expect(screen.getByRole('heading', { level: 1, name: '项目脚本 · 自动化平台' })).toBeTruthy()

    // Collapse rail exposes tooltip-backed icon buttons
    fireEvent.click(nav.getByRole('button', { name: '收起脚本导航' }))
    expect(nav.getByRole('button', { name: '展开并搜索脚本' })).toBeTruthy()
    expect(nav.getByRole('button', { name: '个人脚本' })).toBeTruthy()
    expect(nav.getByRole('button', { name: '项目脚本' })).toBeTruthy()
  })
})
