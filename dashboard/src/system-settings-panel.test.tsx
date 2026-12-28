import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { ConfigurationWorkspace } from './configuration-workspace'
import { SystemSettingsPanel } from './system-settings-panel'
import type { NodeReleaseSummary, SystemSettings } from './types'

const initialSettings: SystemSettings = {
  version: 2,
  updatedAt: '2026-12-08T14:00:00Z',
  nodeUpdate: {
    channel: 'dev',
    targetVersion: 'dev-21-2b4851b',
    releaseSourceUrl: 'https://api.github.com/repos/yttydcs/ai-builder-node/releases',
    rolloutMode: 'manual',
    requireIdle: true,
    defaultWorkerImage: 'ghcr.io/example/node:dev',
    autoCheck: false,
    checkIntervalMinutes: 30,
    autoSetTarget: false,
  },
}

const releaseCurrent: NodeReleaseSummary = {
  version: 'dev-21-2b4851b',
  channel: 'dev',
  commit: '2b4851b987654',
  builtAt: '2026-12-08T12:00:00Z',
  source: 'github',
  artifacts: {
    'linux/amd64': { filename: 'ai-builder-node-linux-amd64', size: 16_777_216, sha256: '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff' },
    'linux/arm64': { filename: 'ai-builder-node-linux-arm64', size: 15_728_640, sha256: 'aaaa1111222233334444555566667777888899990000bbbbccccddddeeeeffff' },
    'windows/amd64': { filename: 'ai-builder-node-windows-amd64.exe', size: 17_825_792, sha256: 'bbbb1111222233334444555566667777888899990000aaaaccccddddeeeeffff' },
  },
}

const releaseNewer: NodeReleaseSummary = {
  version: 'dev-22-9f0a11c',
  channel: 'dev',
  commit: '9f0a11c123456',
  builtAt: '2026-12-08T15:00:00Z',
  source: 'upload',
  artifacts: {
    'linux/amd64': { filename: 'ai-builder-node-linux-amd64', size: 17_000_000, sha256: 'cccc1111222233334444555566667777888899990000aaaabbbbddddeeeeffff' },
  },
}

const limits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeAdminApi(isSiteAdmin = true) {
  const api = new PlatformApi('https://controller.example')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({
    id: 'admin-1',
    name: 'Admin',
    email: 'admin@example.test',
    isSiteAdmin,
  })
  vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
  vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [], limits })
  vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [], limits })
  vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [] })
  const systemSettings = vi.spyOn(api, 'systemSettings').mockResolvedValue({ settings: initialSettings })
  const saveSystemSettings = vi.spyOn(api, 'saveSystemSettings').mockImplementation(async (input) => ({
    settings: {
      version: input.expectedVersion + 1,
      updatedAt: '2026-12-08T16:00:00Z',
      nodeUpdate: input.nodeUpdate,
    },
  }))
  const nodeReleases = vi.spyOn(api, 'nodeReleases').mockResolvedValue({
    releases: [releaseCurrent, releaseNewer],
    targetVersion: initialSettings.nodeUpdate.targetVersion,
  })
  const syncNodeRelease = vi.spyOn(api, 'syncNodeRelease').mockResolvedValue({
    release: {
      version: 'dev-23-77aa88b',
      channel: 'dev',
      artifacts: {
        'linux/amd64': { filename: 'node-linux-amd64', size: 12_000_000, sha256: 'dddd'.repeat(16) },
      },
    },
  })
  const uploadNodeRelease = vi.spyOn(api, 'uploadNodeRelease').mockImplementation(async (_formData, opts) => {
    opts?.onProgress?.(512, 1024)
    opts?.onProgress?.(1024, 1024)
    return {
      release: {
        version: 'v1.5.0',
        source: 'upload',
        artifacts: {
          'windows/amd64': { filename: 'node-windows-amd64.exe', size: 1024, sha256: 'eeee'.repeat(16) },
        },
      },
    }
  })
  const deleteNodeRelease = vi.spyOn(api, 'deleteNodeRelease').mockResolvedValue({ ok: true })
  return { api, systemSettings, saveSystemSettings, nodeReleases, syncNodeRelease, uploadNodeRelease, deleteNodeRelease }
}

describe('SystemSettingsPanel', () => {
  it('loads settings & cached releases, tracks dirty state, and saves with optimistic lock expectedVersion', async () => {
    const { api, saveSystemSettings } = makeAdminApi()
    const onDirtyChange = vi.fn()
    const onSettingsChanged = vi.fn()

    render(
      <SystemSettingsPanel
        api={api}
        active
        navigation={<div />}
        onDirtyChange={onDirtyChange}
        onSettingsChanged={onSettingsChanged}
      />,
    )

    const targetInput = await screen.findByLabelText('目标版本') as HTMLInputElement
    expect(targetInput.value).toBe('dev-21-2b4851b')
    const source = screen.getByLabelText('更新源地址') as HTMLInputElement
    expect(source.placeholder).toBe('https://api.github.com/repos/yttydcs/forkself/releases')
    expect(source.value).toBe(initialSettings.nodeUpdate.releaseSourceUrl)
    expect(screen.getAllByText('linux/amd64', { selector: '.system-artifact-platform' }).length).toBe(2)
    expect(screen.getByText('linux/arm64')).toBeTruthy()
    expect(screen.getByText('windows/amd64')).toBeTruthy()
    expect(screen.getByText('111122223333…')).toBeTruthy()

    const saveBtn = screen.getByRole('button', { name: '保存设置' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)

    fireEvent.change(targetInput, { target: { value: 'dev-22-9f0a11c' } })
    expect(screen.getByText('等设备空闲后再更新。')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: '等待任务结束后再升级' }))
    expect(screen.getByText(/重启后尝试继续一次/)).toBeTruthy()
    expect(saveBtn.disabled).toBe(false)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(screen.getAllByText('有未保存修改').length).toBeGreaterThan(0)

    fireEvent.click(saveBtn)
    await waitFor(() => expect(saveSystemSettings).toHaveBeenCalledWith({
      expectedVersion: 2,
      nodeUpdate: expect.objectContaining({
        targetVersion: 'dev-22-9f0a11c',
        releaseSourceUrl: initialSettings.nodeUpdate.releaseSourceUrl,
        requireIdle: false,
      }),
    }))
    await waitFor(() => expect(screen.getByText('配置版本 v3')).toBeTruthy())
    expect(onSettingsChanged).toHaveBeenLastCalledWith(expect.objectContaining({ version: 3 }))
  })

  it('supports one-click set target version, protects active target from deletion, and deletes unused release', async () => {
    const { api, saveSystemSettings, deleteNodeRelease } = makeAdminApi()
    render(<SystemSettingsPanel api={api} active navigation={<div />} onDirtyChange={vi.fn()} />)

    await screen.findByText('dev-22-9f0a11c')
    const deleteCurrentBtn = screen.getByRole('button', { name: '删除发布包 dev-21-2b4851b' }) as HTMLButtonElement
    const deleteNewerBtn = screen.getByRole('button', { name: '删除发布包 dev-22-9f0a11c' }) as HTMLButtonElement
    expect(deleteCurrentBtn.disabled).toBe(true)
    expect(deleteNewerBtn.disabled).toBe(false)

    // Delete unused release dev-22-9f0a11c
    fireEvent.click(deleteNewerBtn)
    const dialog = await screen.findByRole('dialog', { name: '删除安装包 dev-22-9f0a11c？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(deleteNodeRelease).toHaveBeenCalledWith('dev-22-9f0a11c'))
    await waitFor(() => expect(screen.queryByRole('button', { name: '删除发布包 dev-22-9f0a11c' })).toBeNull())

    // Sync a new version and set it as target
    fireEvent.click(screen.getByRole('button', { name: '从更新源同步' }))
    const syncDialog = await screen.findByRole('dialog', { name: '从更新源同步' })
    fireEvent.change(within(syncDialog).getByLabelText('版本号（选填）'), { target: { value: 'dev-23-77aa88b' } })
    fireEvent.click(within(syncDialog).getByRole('button', { name: '开始同步' }))
    await screen.findByText('dev-23-77aa88b')

    const setButtons = screen.getAllByRole('button', { name: '设为目标版本' })
    fireEvent.click(setButtons[0])
    await waitFor(() => expect(saveSystemSettings).toHaveBeenCalledWith({
      expectedVersion: 2,
      nodeUpdate: expect.objectContaining({ targetVersion: 'dev-23-77aa88b' }),
    }))
  })

  it('uploads a binary package via multipart FormData with platform selection', async () => {
    const { api, uploadNodeRelease } = makeAdminApi()
    render(<SystemSettingsPanel api={api} active navigation={<div />} onDirtyChange={vi.fn()} />)
    await screen.findByLabelText('目标版本')

    fireEvent.click(screen.getByRole('button', { name: '上传安装包' }))
    const dialog = await screen.findByRole('dialog', { name: '上传安装包' })
    fireEvent.change(within(dialog).getByLabelText(/版本号/), { target: { value: 'v1.5.0' } })
    const platformCombo = within(dialog).getByRole('combobox', { name: /目标平台/ })
    fireEvent.keyDown(platformCombo, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: /windows\/amd64/ }))

    const fileInput = within(dialog).getByLabelText(/安装包文件/) as HTMLInputElement
    const file = new File(['dummy-binary'], 'ai-builder-node-windows-amd64.exe', { type: 'application/octet-stream' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    fireEvent.click(within(dialog).getByRole('button', { name: '确认上传' }))
    await waitFor(() => expect(uploadNodeRelease).toHaveBeenCalledTimes(1))
    const formData = uploadNodeRelease.mock.calls[0][0]
    expect(formData.get('version')).toBe('v1.5.0')
    expect(formData.get('os')).toBe('windows')
    expect(formData.get('arch')).toBe('amd64')
    expect(formData.get('file')).toBe(file)
    await screen.findByText('v1.5.0')
  })

  it('toggles scheduled auto-check options, validates interval, submits writable fields only, and displays check status & errors', async () => {
    const { api, systemSettings, saveSystemSettings } = makeAdminApi()
    systemSettings.mockResolvedValue({
      settings: {
        ...initialSettings,
        nodeUpdate: {
          ...initialSettings.nodeUpdate,
          lastCheckedAt: '2026-12-08T15:30:00Z',
          latestAvailableVersion: 'dev-22-9f0a11c',
          lastCheckError: '上游返回 403 rate limit',
        },
      },
    })

    render(<SystemSettingsPanel api={api} active navigation={<div />} onDirtyChange={vi.fn()} />)
    await screen.findByLabelText('目标版本')

    // Read-only auto-check status shown when present
    expect(screen.getByText(/上次检查：/)).toBeTruthy()
    expect(screen.getByText(/上游最新：/)).toBeTruthy()
    expect(screen.getByText('上次自动检查异常：上游返回 403 rate limit')).toBeTruthy()

    // Sub-options hidden while autoCheck is false
    expect(screen.queryByLabelText('检查间隔（分钟）')).toBeNull()
    expect(screen.queryByRole('switch', { name: '发现新版本后自动设为目标版本' })).toBeNull()

    // Enable auto-check -> reveals interval & autoSetTarget
    fireEvent.click(screen.getByRole('switch', { name: '定时检查新版本' }))
    const intervalInput = screen.getByLabelText('检查间隔（分钟）') as HTMLInputElement
    expect(intervalInput.value).toBe('30')
    fireEvent.change(intervalInput, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    expect(await screen.findByText('检查间隔须为 5 到 1440 之间的整数（分钟）。')).toBeTruthy()
    expect(saveSystemSettings).not.toHaveBeenCalled()

    // Set valid interval & enable autoSetTarget
    fireEvent.change(intervalInput, { target: { value: '45' } })
    fireEvent.click(screen.getByRole('switch', { name: '发现新版本后自动设为目标版本' }))

    // Clicking "设为目标版本" should only submit targetVersion with persisted autoCheck=false and keep unsaved draft intact
    const setButtons = screen.getAllByRole('button', { name: '设为目标版本' })
    fireEvent.click(setButtons[0])
    await waitFor(() => expect(saveSystemSettings).toHaveBeenCalledWith({
      expectedVersion: 2,
      nodeUpdate: expect.objectContaining({
        targetVersion: 'dev-22-9f0a11c',
        autoCheck: false,
        checkIntervalMinutes: 30,
        autoSetTarget: false,
      }),
    }))
    // Unsaved auto-check draft edits remain in form
    expect(screen.getByRole('switch', { name: '定时检查新版本' }).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByLabelText('检查间隔（分钟）') as HTMLInputElement).value).toBe('45')

    // Now submit full form -> persists autoCheck, checkIntervalMinutes, autoSetTarget without read-only fields
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() => expect(saveSystemSettings).toHaveBeenLastCalledWith({
      expectedVersion: 3,
      nodeUpdate: expect.objectContaining({
        targetVersion: 'dev-22-9f0a11c',
        autoCheck: true,
        checkIntervalMinutes: 45,
        autoSetTarget: true,
      }),
    }))
    const lastCallPayload = saveSystemSettings.mock.calls.at(-1)?.[0].nodeUpdate as Record<string, unknown>
    expect(lastCallPayload).not.toHaveProperty('lastCheckedAt')
    expect(lastCallPayload).not.toHaveProperty('lastCheckError')
    expect(lastCallPayload).not.toHaveProperty('latestAvailableVersion')
  })
})

describe('ConfigurationWorkspace admin pages', () => {
  it('opens the plugin catalog independently without loading node settings or releases', async () => {
    const { api, systemSettings, nodeReleases } = makeAdminApi()
    render(<ConfigurationWorkspace api={api} active isAdmin sessions={[]} machines={[]} events={{}} onDirtyChange={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox', { name: '搜索配置' }), { target: { value: 'Harness插件' } })
    fireEvent.click(screen.getByRole('treeitem', { name: '插件' }))
    const plugins = within(await screen.findByRole('main', { name: '插件' }))
    expect(plugins.getByRole('region', { name: 'Harness' })).toBeTruthy()
    const preview = within(plugins.getByRole('region', { name: '文件预览' }))
    const web = preview.getByRole('group', { name: '网页预览' })
    expect(web.textContent).toContain('HTML')
    expect(web.textContent).toContain('框选')
    expect(preview.getByRole('group', { name: '源码 / 原文' }).textContent).toContain('按行')
    const search = plugins.getByLabelText('搜索插件')
    fireEvent.change(search, { target: { value: ' xlsx ' } })
    expect(plugins.getByRole('group', { name: 'Excel 工作簿' }).textContent).toContain('单元格')
    expect(plugins.queryByRole('region', { name: 'Harness' })).toBeNull()
    expect(plugins.queryByRole('group', { name: '网页预览' })).toBeNull()
    fireEvent.change(search, { target: { value: 'unknown-format' } })
    expect(plugins.getByRole('status').textContent).toContain('没有匹配')
    expect(plugins.queryByRole('region')).toBeNull()
    expect(screen.queryByRole('button', { name: '保存设置' })).toBeNull()
    expect(systemSettings).not.toHaveBeenCalled()
    expect(nodeReleases).not.toHaveBeenCalled()
  })

  it('protects unsaved settings before navigating to plugins', async () => {
    const { api, saveSystemSettings } = makeAdminApi()
    render(<ConfigurationWorkspace api={api} active isAdmin sessions={[]} machines={[]} events={{}} onDirtyChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('treeitem', { name: '系统设置' }))
    const field = await screen.findByLabelText('目标版本') as HTMLInputElement
    fireEvent.change(field, { target: { value: 'dev-next' } })
    fireEvent.click(screen.getByRole('treeitem', { name: '插件' }))
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(field.value).toBe('dev-next')
    expect(screen.queryByRole('main', { name: '插件' })).toBeNull()
    fireEvent.click(screen.getByRole('treeitem', { name: '插件' }))
    fireEvent.click(screen.getByRole('button', { name: '放弃并切换' }))
    expect(screen.getByRole('main', { name: '插件' })).toBeTruthy()
    expect(saveSystemSettings).not.toHaveBeenCalled()
  })

  it('requires a verified site administrator even if the parent still reports admin access', () => {
    const { api } = makeAdminApi(false)
    const props = { api, active: true, isAdmin: true, sessions: [], machines: [], events: {}, onDirtyChange: vi.fn() }
    const { rerender } = render(<ConfigurationWorkspace {...props} />)
    const expectHidden = () => expect(screen.queryAllByRole('treeitem', { name: /^(插件|系统设置)$/ })).toHaveLength(0)
    expectHidden()
    const search = screen.getByRole('textbox', { name: '搜索配置' })
    fireEvent.change(search, { target: { value: 'Harness插件' } })
    expectHidden()
    fireEvent.change(search, { target: { value: '' } })
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ ...api.currentUser!, isSiteAdmin: true })
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(false)
    rerender(<ConfigurationWorkspace {...props} />)
    expectHidden()
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
    vi.spyOn(api, 'hasLegacyCredential', 'get').mockReturnValue(true)
    rerender(<ConfigurationWorkspace {...props} />)
    expectHidden()
  })

  it.each(['系统设置', '插件'])('exits %s and clears pending navigation on admin revocation', async page => {
    const { api } = makeAdminApi()
    const props = { api, active: true, sessions: [], machines: [], events: {}, onDirtyChange: vi.fn() }
    const { rerender } = render(<ConfigurationWorkspace {...props} isAdmin />)
    fireEvent.click(screen.getByRole('treeitem', { name: page }))
    expect(screen.getByRole('main', { name: page })).toBeTruthy()
    if (page === '系统设置') {
      fireEvent.change(await screen.findByLabelText('目标版本'), { target: { value: 'dev-next' } })
      fireEvent.click(screen.getByRole('treeitem', { name: '插件' }))
      expect(screen.getByText('放弃未保存的修改？')).toBeTruthy()
    }
    rerender(<ConfigurationWorkspace {...props} isAdmin={false} />)
    expect(screen.queryByText('放弃未保存的修改？')).toBeNull()
    expect(screen.queryByRole('main', { name: page, hidden: true })).toBeNull()
    expect(screen.queryAllByRole('treeitem', { name: /^(插件|系统设置)$/ })).toHaveLength(0)
    rerender(<ConfigurationWorkspace {...props} isAdmin />)
    expect(screen.queryByRole('main', { name: page })).toBeNull()
  })

  it('hides admin pages until the workspace grants access', async () => {
    const { api } = makeAdminApi()
    const { rerender } = render(
      <ConfigurationWorkspace
        api={api}
        active
        isAdmin={false}
        machines={[]}
        sessions={[]}
        events={{}}
        onDirtyChange={vi.fn()}
      />,
    )
    expect(screen.queryByRole('treeitem', { name: '系统设置' })).toBeNull()
    expect(screen.queryByRole('treeitem', { name: '插件' })).toBeNull()

    rerender(
      <ConfigurationWorkspace
        api={api}
        active
        isAdmin
        machines={[]}
        sessions={[]}
        events={{}}
        onDirtyChange={vi.fn()}
      />,
    )
    const item = screen.getByRole('treeitem', { name: '系统设置' })
    expect(screen.getByRole('treeitem', { name: '插件' })).toBeTruthy()
    fireEvent.click(item)
    await screen.findByRole('heading', { name: '系统设置' })
  })

  it('edits and validates attachment storage quota including 0 for unlimited', async () => {
    const { api, systemSettings, saveSystemSettings } = makeAdminApi()
    systemSettings.mockResolvedValue({
      settings: {
        ...initialSettings,
        attachmentQuota: {
          maxAssetBytes: 16 * 1024 * 1024,
          maxAccountBytes: 10240 * 1024 * 1024,
          maxAssets: 50000,
        },
      },
    })
    saveSystemSettings.mockImplementation(async (input) => ({
      settings: {
        version: input.expectedVersion + 1,
        updatedAt: '2026-12-28T05:30:00Z',
        nodeUpdate: input.nodeUpdate,
        ...(input.attachmentQuota ? { attachmentQuota: input.attachmentQuota } : {}),
      },
    }))

    render(<SystemSettingsPanel api={api} active navigation={<div />} onDirtyChange={vi.fn()} />)

    const singleInput = await screen.findByLabelText('单个附件上限') as HTMLInputElement
    const totalInput = screen.getByLabelText('每账号附件总容量') as HTMLInputElement
    const countInput = screen.getByLabelText('每账号附件数量') as HTMLInputElement
    expect(singleInput.value).toBe('16')
    expect(totalInput.value).toBe('10240')
    expect(countInput.value).toBe('50000')
    expect(screen.getByText('单文件 16 MiB · 每账号 10 GiB · 50,000 个')).toBeTruthy()

    // Total capacity > 0 but smaller than single attachment limit must show friendly validation error
    fireEvent.change(singleInput, { target: { value: '32' } })
    fireEvent.change(totalInput, { target: { value: '16' } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    expect(await screen.findByText(/每账号附件总容量不能小于单个附件上限/)).toBeTruthy()
    expect(saveSystemSettings).not.toHaveBeenCalled()

    // Setting 0 for total capacity & attachment count means unlimited
    fireEvent.change(totalInput, { target: { value: '0' } })
    fireEvent.change(countInput, { target: { value: '0' } })
    expect(screen.getByText('单文件 32 MiB · 每账号 不限容量 · 不限数量')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() => expect(saveSystemSettings).toHaveBeenCalledWith({
      expectedVersion: 2,
      nodeUpdate: expect.objectContaining({ targetVersion: 'dev-21-2b4851b' }),
      attachmentQuota: {
        maxAssetBytes: 32 * 1024 * 1024,
        maxAccountBytes: 0,
        maxAssets: 0,
      },
    }))
    await waitFor(() => expect(screen.getByText('配置版本 v3')).toBeTruthy())
  })
})
