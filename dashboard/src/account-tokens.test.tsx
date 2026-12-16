import { StrictMode } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { AccountTokensPanel } from './account-tokens-panel'
import type { PersonalAccessToken } from './memory-contract'
import type { Project } from './types'

const projects: Project[] = [
  { id: 'project_1', name: '核心仓库', ownerId: 'user_1', createdAt: '2026-11-27T00:00:00Z', updatedAt: '2026-11-27T00:00:00Z', myRole: 'owner' },
  { id: 'project_2', name: '文档站', ownerId: 'user_2', createdAt: '2026-11-27T00:00:00Z', updatedAt: '2026-11-27T00:00:00Z', myRole: 'editor' },
]

const existingToken: PersonalAccessToken = {
  id: 'memtok_existing',
  name: 'Codex Desktop',
  prefix: 'amem_1a2b3c4d',
  mode: 'write',
  scopes: ['memory', 'files'],
  allowDelete: false,
  allScopes: false,
  includeGlobal: false,
  projectIds: ['project_1'],
  createdAt: '2026-11-27T00:00:00Z',
  lastUsedAt: '2026-11-28T00:00:00Z',
}

function makeApi() {
  const value = new PlatformApi('https://controller.example')
  vi.spyOn(value, 'currentUser', 'get').mockReturnValue({ id: 'user_1', name: 'Owner', email: 'owner@example.test' })
  return value
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AccountTokensPanel', () => {
  it('lists tokens with scope/mode badges, creates scoped tokens with one-time copyable secret banner, enforces limits and revokes via ConfirmDialog', async () => {
    const api = makeApi()
    let current: PersonalAccessToken[] = [existingToken]
    vi.spyOn(api, 'accountTokens').mockImplementation(async () => ({
      tokens: current,
      limits: { maxTokensPerUser: 2 },
    }))
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const storage = vi.spyOn(Storage.prototype, 'setItem')

    const created: PersonalAccessToken = {
      id: 'memtok_created',
      name: 'CI Automation',
      prefix: 'amem_deadbeef',
      mode: 'write',
      scopes: ['memory', 'files', 'scripts'],
      allowDelete: true,
      allScopes: true,
      includeGlobal: true,
      projectIds: [],
      createdAt: '2026-11-29T00:00:00Z',
    }
    const createSpy = vi.spyOn(api, 'createAccountToken').mockImplementation(async () => {
      current = [created, existingToken]
      return { token: created, secret: 'amem_secret_123' }
    })
    const revokeSpy = vi.spyOn(api, 'revokeAccountToken').mockImplementation(async (id) => {
      const revoked = { ...(current.find((item) => item.id === id) ?? existingToken), revokedAt: '2026-11-29T02:00:00Z' }
      current = current.map((item) => (item.id === id ? revoked : item))
      return { token: revoked }
    })

    render(<AccountTokensPanel api={api} active projects={projects} />)
    await screen.findByText('Codex Desktop')
    expect(screen.getByText('读写')).toBeTruthy()
    expect(screen.getByText('核心仓库')).toBeTruthy()
    expect(screen.queryByText('project_1')).toBeNull()
    expect(screen.getByText('记忆')).toBeTruthy()
    expect(screen.getByText('文件')).toBeTruthy()
    expect(screen.getByText(/最后使用/)).toBeTruthy()

    // Open create modal and configure scopes + allowDelete
    fireEvent.click(screen.getByRole('button', { name: /新建令牌/ }))
    const dialog = await screen.findByRole('dialog', { name: '新建令牌' })
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'CI Automation' } })

    // Unchecking all module scopes disables submit and shows validation alert
    const memoryBox = within(dialog).getByRole('checkbox', { name: '记忆' })
    expect(memoryBox.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(memoryBox)
    expect(within(dialog).getByText('请至少选择一个权限模块。')).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: '创建令牌' }) as HTMLButtonElement).disabled).toBe(true)

    // Re-check memory, plus files and scripts, and allow permanent delete
    fireEvent.click(memoryBox)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '文件' }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '脚本' }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '允许永久删除' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建令牌' }))

    await screen.findByDisplayValue('amem_secret_123')
    expect(createSpy).toHaveBeenCalledWith({
      name: 'CI Automation',
      mode: 'write',
      scopes: ['memory', 'files', 'scripts'],
      allowDelete: true,
      allScopes: true,
      includeGlobal: true,
      projectIds: [],
    })
    expect(screen.queryByRole('dialog', { name: '新建令牌' })).toBeNull()

    // Copy failure shows toast without crashing
    fireEvent.click(screen.getByRole('button', { name: /复制明文/ }))
    await screen.findByText('剪贴板不可用，请手动选择文本复制。')

    // Dismissing before copy prompts ConfirmDialog
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    const closeGuard = await screen.findByRole('dialog', { name: '确认关闭明文令牌提示？' })
    fireEvent.click(within(closeGuard).getByRole('button', { name: '返回复制' }))
    await screen.findByDisplayValue('amem_secret_123')

    // Copy succeeds, never persists to storage, and dismisses cleanly
    fireEvent.click(screen.getByRole('button', { name: /复制明文/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('amem_secret_123'))
    expect(storage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '我已保存，收起' }))
    expect(screen.queryByDisplayValue('amem_secret_123')).toBeNull()

    // Token limit enforcement
    await screen.findByText(/已达到有效访问令牌上限（2\/2）/)
    expect((screen.getByRole('button', { name: /新建令牌/ }) as HTMLButtonElement).disabled).toBe(true)

    // Revoke requires ConfirmDialog
    const revokeButtons = screen.getAllByRole('button', { name: '吊销' })
    fireEvent.click(revokeButtons[1])
    const revokeDialog = await screen.findByRole('dialog', { name: '吊销访问令牌？' })
    expect(revokeSpy).not.toHaveBeenCalled()
    fireEvent.click(within(revokeDialog).getByRole('button', { name: '确认吊销' }))
    await screen.findByText(/已吊销「Codex Desktop」/)
    expect(revokeSpy).toHaveBeenCalledWith('memtok_existing')
    await screen.findByText('已吊销')
  })

  it('hides allowDelete when mode is read, supports explicit project selection, and saves secret.memory_token under StrictMode', async () => {
    const api = makeApi()
    vi.spyOn(api, 'accountTokens').mockResolvedValue({ tokens: [], limits: { maxTokensPerUser: 32 } })
    const created: PersonalAccessToken = {
      id: 'memtok_read',
      name: 'Reader Bot',
      prefix: 'amem_read1234',
      mode: 'read',
      scopes: ['memory', 'tables'],
      allowDelete: false,
      allScopes: false,
      includeGlobal: false,
      projectIds: ['project_2'],
      createdAt: '2026-11-29T00:00:00Z',
    }
    const createSpy = vi.spyOn(api, 'createAccountToken').mockResolvedValue({ token: created, secret: 'amem_read_secret' })
    vi.spyOn(api, 'configurationVariables').mockResolvedValue({
      version: 2,
      variables: [{ name: 'corp_host', secret: false, value: 'https://corp.example' }],
      builtins: [],
      machineOrigins: {},
    })
    const saveVars = vi.spyOn(api, 'saveConfigurationVariables').mockResolvedValue({
      version: 3,
      variables: [
        { name: 'corp_host', secret: false, value: 'https://corp.example' },
        { name: 'memory_token', secret: true, hasValue: true },
      ],
      builtins: [],
      machineOrigins: {},
    })

    render(<StrictMode><AccountTokensPanel api={api} active projects={projects} /></StrictMode>)
    fireEvent.click(await screen.findByRole('button', { name: /新建令牌/ }))
    const dialog = await screen.findByRole('dialog', { name: '新建令牌' })

    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'Reader Bot' } })
    // Check allowDelete under write, then switch to read -> allowDelete disappears and resets to false
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '允许永久删除' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /访问模式/ }))
    fireEvent.click(screen.getByRole('option', { name: '只读' }))
    expect(within(dialog).queryByRole('checkbox', { name: '允许永久删除' })).toBeNull()

    fireEvent.click(within(dialog).getByRole('checkbox', { name: '数据表格' }))

    // Uncheck allScopes and pick project_2 only
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /允许访问全部可见范围/ }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '包含全局与个人资源' }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '文档站' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建令牌' }))

    await screen.findByDisplayValue('amem_read_secret')
    expect(createSpy).toHaveBeenCalledWith({
      name: 'Reader Bot',
      mode: 'read',
      scopes: ['memory', 'tables'],
      allowDelete: false,
      allScopes: false,
      includeGlobal: false,
      projectIds: ['project_2'],
    })

    // Save to secret.memory_token
    fireEvent.click(screen.getByRole('button', { name: /保存到 secret\.memory_token/ }))
    await waitFor(() => expect(saveVars).toHaveBeenCalledWith({
      expectedVersion: 2,
      variables: [
        { name: 'corp_host', secret: false, value: 'https://corp.example' },
        { name: 'memory_token', secret: true, value: 'amem_read_secret' },
      ],
    }))
    await screen.findByText(/已加密保存到配置变量 secret\.memory_token/)
    fireEvent.click(screen.getByRole('button', { name: '我已保存，收起' }))
    expect(screen.queryByRole('dialog', { name: '确认关闭明文令牌提示？' })).toBeNull()
  })
})
