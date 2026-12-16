import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { ConfigurationWorkspace } from './configuration-workspace'
import {
  BUILTIN_MEMORY_MCP_TEMPLATE,
  extractConfigurationVariables,
} from './configuration-variables-contract'
import type { ConfigurationVariablesResponse } from './configuration-variables-contract'
import type { Configuration, LibraryLimits } from './resource-contract'
import type { Machine } from './types'

vi.mock('./configuration-content-editor', async () => ({
  ConfigurationContentEditor: (await import('./configuration-library.test-helpers')).ConfigurationEditorFixture,
}))

const limits: LibraryLimits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const machine: Machine = {
  id: 'machine_1',
  ownerId: 'owner_1',
  name: 'WATCHOUT · 本机',
  os: 'windows',
  arch: 'amd64',
  version: '1',
  instanceId: 'inst_1',
  capacity: 4,
  roots: ['D:\\project'],
  harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true } }],
  lastSeen: '2026-11-30T00:00:00Z',
  online: true,
  revoked: false,
  resourceSync: true,
}
const builtinMcp: Configuration = {
  id: 'cfg_mcp',
  name: 'AI Builder 共享记忆（MCP）',
  kind: 'json',
  category: 'mcp',
  integrationKey: 'ai-builder-memory-mcp',
  filename: 'mcp.json',
  size: BUILTIN_MEMORY_MCP_TEMPLATE.length,
  version: 1,
  createdAt: '2026-11-30T00:00:00Z',
  updatedAt: '2026-11-30T00:00:00Z',
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('configuration template variables', () => {
  it('extracts only platform, var and secret placeholders while ignoring shell and foreign template syntax', () => {
    const content = [
      'url = "{{ platform.origin }}/api/v1/mcp/memory"',
      'gateway = "{{var.corp_gateway}}"',
      'token = "{{secret.memory_token}}"',
      'dup = "{{platform.origin}}"',
      'github = "${{secret.ignored}}"',
      'helm = "{{ .Values.image }}"',
      'vue = "{{ count }}"',
      'env = "${AIB_MEMORY_MCP_TOKEN}"',
    ].join('\n')
    expect(extractConfigurationVariables(content)).toEqual([
      { raw: '{{platform.origin}}', namespace: 'platform', name: 'origin', fullName: 'platform.origin' },
      { raw: '{{var.corp_gateway}}', namespace: 'var', name: 'corp_gateway', fullName: 'var.corp_gateway' },
      { raw: '{{secret.memory_token}}', namespace: 'secret', name: 'memory_token', fullName: 'secret.memory_token' },
    ])
  })

  it('shows inline variable status chips in the MCP editor, jumps to prefilled creation, and saves encrypted secret variables', async () => {
    const api = new PlatformApi()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner_1', name: 'Owner', email: 'owner@example.test' })
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
    vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [builtinMcp], limits })
    vi.spyOn(api, 'configuration').mockResolvedValue({ ...builtinMcp, content: BUILTIN_MEMORY_MCP_TEMPLATE })
    vi.spyOn(api, 'configurationSyncPolicy').mockResolvedValue({ policy: { resourceId: builtinMcp.id, version: 0, autoSync: false, scope: 'all', machineIds: [], harnesses: [] }, deployments: [] })

    let state: ConfigurationVariablesResponse = {
      version: 0,
      variables: [],
      builtins: [
        { name: 'platform.origin', description: '目标设备连接平台的根地址', defaultValue: 'http://127.0.0.1:24002' },
        { name: 'platform.memoryMcpUrl', description: '平台共享记忆 MCP 地址', defaultValue: 'http://127.0.0.1:24002/api/v1/mcp/memory' },
        { name: 'platform.memoryRestUrl', description: '平台共享记忆 REST 地址', defaultValue: 'http://127.0.0.1:24002/api/v1/memory' },
      ],
      machineOrigins: { [machine.id]: 'http://127.0.0.1:24000' },
    }
    vi.spyOn(api, 'configurationVariables').mockImplementation(async () => state)
    const saveVars = vi.spyOn(api, 'saveConfigurationVariables').mockImplementation(async input => {
      state = {
        ...state,
        version: input.expectedVersion + 1,
        variables: input.variables.map(item => item.secret
          ? { name: item.name, secret: true, hasValue: Boolean(item.value || item.keepValue) }
          : { name: item.name, secret: false, value: item.value ?? '', ...(item.machineOverrides ? { machineOverrides: item.machineOverrides } : {}) }),
      }
      return state
    })

    render(<ConfigurationWorkspace api={api} active machines={[machine]} sessions={[]} events={{}} onDirtyChange={vi.fn()} />)

    fireEvent.click(await screen.findByRole('treeitem', { name: 'MCP' }))
    fireEvent.click(await screen.findByRole('treeitem', { name: builtinMcp.name }))

    const chipBar = await screen.findByLabelText('已引用的配置变量')
    const platformChip = within(chipBar).getByText('{{platform.origin}}').closest('.configuration-variable-chip')!
    expect(platformChip.hasAttribute('title')).toBe(false)
    fireEvent.mouseEnter(platformChip)
    expect(screen.getByRole('tooltip').textContent).toBe('同步到设备时按目标设备地址自动替换')
    fireEvent.mouseLeave(platformChip)
    const missingChip = await within(chipBar).findByRole('button', { name: /memory_token.*未配置/ })
    fireEvent.click(missingChip)

    const modal = await screen.findByRole('dialog', { name: '新增配置变量' })
    expect((within(modal).getByLabelText(/变量名/) as HTMLInputElement).value).toBe('memory_token')
    expect((within(modal).getByRole('checkbox', { name: /作为密钥加密存储/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.change(within(modal).getByLabelText('默认密钥值'), { target: { value: 'amem_test_secret_value' } })
    fireEvent.click(within(modal).getByRole('button', { name: '保存变量' }))

    await waitFor(() => expect(saveVars).toHaveBeenCalledWith({
      expectedVersion: 0,
      variables: [{ name: 'memory_token', secret: true, value: 'amem_test_secret_value' }],
    }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新增配置变量' })).toBeNull())
    expect(screen.getByText('默认值已加密保存')).toBeTruthy()
    expect(screen.getByText('http://127.0.0.1:24000')).toBeTruthy()
    for (const syntax of ['{{secret.memory_token}}', '{{platform.origin}}']) {
      const token = screen.getByRole('button', { name: syntax })
      expect(token.hasAttribute('title')).toBe(false)
      fireEvent.focus(token)
      expect(screen.getByRole('tooltip').textContent).toBe(`复制 ${syntax}`)
      fireEvent.blur(token)
    }

    // Navigate back to MCP config and verify the chip now reports configured.
    fireEvent.click(screen.getByRole('treeitem', { name: builtinMcp.name }))
    const updatedChips = await screen.findByLabelText('已引用的配置变量')
    expect(within(updatedChips).getByText(/已加密配置/)).toBeTruthy()
  })

  it('inserts a variable placeholder from the editor menu', async () => {
    const api = new PlatformApi()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner_1', name: 'Owner', email: 'owner@example.test' })
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
    const plainCfg: Configuration = { ...builtinMcp, id: 'cfg_plain', name: '普通文本', kind: 'text', category: 'general', integrationKey: undefined, filename: 'note.txt' }
    vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [plainCfg], limits })
    vi.spyOn(api, 'configuration').mockResolvedValue({ ...plainCfg, content: 'API:' })
    vi.spyOn(api, 'configurationVariables').mockResolvedValue({
      version: 1,
      variables: [{ name: 'gateway', secret: false, value: 'https://gw.example' }],
      builtins: [{ name: 'platform.origin', description: '根地址', defaultValue: 'https://builder.example' }],
      machineOrigins: {},
    })

    render(<ConfigurationWorkspace api={api} active machines={[]} sessions={[]} events={{}} onDirtyChange={vi.fn()} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '通用配置' }))
    fireEvent.click(await screen.findByRole('treeitem', { name: plainCfg.name }))
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('API:'))

    fireEvent.click(screen.getByRole('button', { name: '插入变量' }))
    const menu = await screen.findByRole('menu', { name: '可用配置变量' })
    fireEvent.click(await within(menu).findByRole('menuitem', { name: /var\.gateway/ }))
    expect(screen.getByLabelText('配置内容').textContent).toBe('API: {{var.gateway}}')
  })
})
