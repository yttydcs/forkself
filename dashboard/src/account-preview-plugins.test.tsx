import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountPreviewPlugins } from './account-preview-plugins'
import { PlatformApi } from './api'
import { PersonalPluginProvider } from './personal-plugin-context'
import { DeliveredPluginTrial } from './personal-preview'
import type { PersonalPreviewPlugin } from './preview-plugin-contract'

const plugin: PersonalPreviewPlugin = {
  id: 'example.palette', name: '色板', version: '1.0.0', type: 'preview', entry: 'index.html',
  extensions: ['palette'], enabled: true, sha256: 'a'.repeat(64),
}

function setup(installed: PersonalPreviewPlugin[] = []) {
  const api = new PlatformApi()
  const verified = vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  const list = vi.spyOn(api, 'previewPlugins').mockResolvedValue(installed)
  const inspect = vi.spyOn(api, 'inspectPreviewPlugin').mockResolvedValue({ ...plugin, html: '<p>Preview</p>' })
  const install = vi.spyOn(api, 'installPreviewPlugin').mockResolvedValue(plugin)
  return { api, verified, list, inspect, install }
}

async function selectPackage() {
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: '从 ZIP 安装' }).disabled).toBe(false))
  const file = new File(['zip'], 'demo.zip')
  fireEvent.change(screen.getByLabelText('选择预览插件包'), { target: { files: [file] } })
  return file
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('个人预览插件', () => {
  it('账号重新验证期间隐藏个人插件并保留工作台草稿', async () => {
    const { api, verified, list } = setup([plugin])
    const workbench = () => <PersonalPluginProvider api={api}>
      <input aria-label="草稿" />
      <AccountPreviewPlugins />
    </PersonalPluginProvider>
    const { rerender } = render(workbench())
    await screen.findByLabelText('启用 色板')
    fireEvent.change(screen.getByLabelText('草稿'), { target: { value: '未发送' } })
    verified.mockReturnValue(false)
    rerender(workbench())
    expect(screen.queryByLabelText('我的预览插件')).toBeNull()
    verified.mockReturnValue(true)
    rerender(workbench())
    await screen.findByLabelText('启用 色板')
    expect(screen.getByLabelText<HTMLInputElement>('草稿').value).toBe('未发送')
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('读取已有插件之前不能从会话附件开始试用', async () => {
    const { api } = setup()
    render(<PersonalPluginProvider api={api}>
      <DeliveredPluginTrial attachment={{ assetId: 'asset_demo', name: 'demo.fsplugin.zip', size: 128 }} url="/plugin.zip" />
    </PersonalPluginProvider>)
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '试用预览插件' })
    expect(button.disabled).toBe(true)
    await waitFor(() => expect(button.disabled).toBe(false))
  })

  it.each([false, true])('检查插件包后需明确确认，绑定待安装包及原包摘要（替换 = %s）', async replace => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    const old = { ...plugin, version: '0.9.0', sha256: 'b'.repeat(64) }
    const { api, list, inspect, install } = setup(replace ? [old] : [])
    render(<PersonalPluginProvider api={api}><AccountPreviewPlugins /></PersonalPluginProvider>)
    const confirm = () => screen.findByRole('button', { name: replace ? '确认替换' : '确认安装' })
    const first = await selectPackage()
    await confirm()
    expect(inspect).toHaveBeenCalledWith(first, expect.any(AbortSignal))
    expect(document.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(install).not.toHaveBeenCalled()
    const second = await selectPackage()
    list.mockResolvedValue([plugin])
    fireEvent.click(await confirm())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(install).toHaveBeenCalledExactlyOnceWith(second, plugin.sha256, replace ? old.sha256 : undefined)
    expect(list).toHaveBeenCalledTimes(2)
  })
})
