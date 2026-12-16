import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { DeviceCredentials } from './device-credentials'
import { DeviceWorkspace } from './device-workspace'
import { LibraryWorkspace } from './resource-library'
import { SubscriptionAccounts } from './subscription-accounts'
import type { Credential } from './device-resource-contract'

vi.mock('./configuration-content-editor', async () => ({ ConfigurationContentEditor: (await import('./configuration-library.test-helpers')).ConfigurationEditorFixture }))
const metadata = { id: 'private', name: 'Private', version: 3, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }
const limits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const credential: Credential = { ...metadata, type: 'ssh_key', hasSecret: true }
function api() { const value = new PlatformApi(); vi.spyOn(value, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' }); vi.spyOn(value, 'accountPools').mockResolvedValue({ accountPools: [] }); return value }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { resolve, promise } }
async function credentialTransport() {
  let owner = 'actor-a', loseFirstResponse = true
  const writes: { owner: string; key: string; secret: string }[] = []
  const receipts = new Map<string, { owner: string; credential: Credential }>()
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname
    if (path.endsWith('/auth/login')) owner = 'actor-b'
    if (path.endsWith('/auth/me') || path.endsWith('/auth/login')) return json({ user: { id: owner, name: owner, email: `${owner}@example.test` }, csrfToken: `synthetic-${owner}` })
    if (path.endsWith('/credentials') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      const key = (init.headers as Record<string, string>)['Idempotency-Key']
      writes.push({ owner, key, secret: body.secret })
      const scope = `${owner}:${key}`
      if (!receipts.has(scope)) receipts.set(scope, { owner, credential: { ...metadata, id: `created-${receipts.size + 1}`, name: body.name, type: body.type, version: 1, hasSecret: true } })
      if (loseFirstResponse) { loseFirstResponse = false; throw new TypeError('synthetic lost mutation receipt') }
      return json({ credential: receipts.get(scope)!.credential })
    }
    if (path.endsWith('/credentials')) return json({ credentials: [...receipts.values()].filter(entry => entry.owner === owner).map(entry => entry.credential), limits })
    const id = path.split('/').at(-1)
    const found = [...receipts.values()].find(entry => entry.owner === owner && entry.credential.id === id)
    if (found) return json({ credential: { ...found.credential, notes: '' } })
    throw new Error(`Unexpected synthetic credential request: ${path}`)
  }))
  const value = new PlatformApi('https://controller.example.test')
  await value.me()
  return { value, writes, receipts }
}
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
describe('private device and account editors', () => {
  it('keeps an uncertain credential save idempotent when its unchanged draft is hidden and shown before retry', async () => {
    const transport = await credentialTransport(), save = vi.spyOn(transport.value, 'saveCredential')
    const storage = vi.spyOn(Storage.prototype, 'setItem')
    const props = { api: transport.value, active: true, onSelect: vi.fn(), onDirtyChange: vi.fn() }
    const view = render(<DeviceCredentials {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '新建凭据' }))
    await waitFor(() => expect(screen.getByLabelText('凭据名称').matches(':disabled')).toBe(false))
    fireEvent.change(screen.getByLabelText('凭据名称'), { target: { value: 'Uncertain key' } })
    fireEvent.click(screen.getByRole('button', { name: /^凭据类型/ }))
    fireEvent.click(screen.getByRole('option', { name: 'SSH 私钥' }))
    const secret = 'synthetic key line one\nline two\n'
    fireEvent.change(screen.getByLabelText('密钥内容'), { target: { value: secret } })
    fireEvent.click(screen.getByRole('button', { name: '保存凭据' }))
    await screen.findByText('无法连接服务。请检查网络或稍后重试。')
    view.rerender(<DeviceCredentials {...props} active={false} />)
    view.rerender(<DeviceCredentials {...props} />)
    await waitFor(() => expect(screen.getByRole('button', { name: '保存凭据' }).hasAttribute('disabled')).toBe(false))
    expect((screen.getByLabelText('密钥内容') as HTMLTextAreaElement).value).toBe(secret)
    expect(transport.writes).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '保存凭据' }))
    await screen.findByText('连接凭据已创建并关联。')
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1][1]).toBe(save.mock.calls[0][1])
    expect(transport.writes[1].key).toBe(transport.writes[0].key)
    expect(transport.receipts.size).toBe(1)
    expect(storage).not.toHaveBeenCalled()
  })
  it('drops an uncertain old-account credential attempt and secret before a new actor edits or saves', async () => {
    const transport = await credentialTransport(), storage = vi.spyOn(Storage.prototype, 'setItem')
    render(<DeviceCredentials api={transport.value} active onSelect={vi.fn()} onDirtyChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '新建凭据' }))
    await waitFor(() => expect(screen.getByLabelText('凭据名称').matches(':disabled')).toBe(false))
    fireEvent.change(screen.getByLabelText('凭据名称'), { target: { value: 'Actor A draft' } })
    fireEvent.change(screen.getByLabelText('密钥内容'), { target: { value: 'synthetic-actor-a-secret' } })
    fireEvent.click(screen.getByRole('button', { name: '保存凭据' }))
    await screen.findByText('无法连接服务。请检查网络或稍后重试。')
    await act(async () => { await transport.value.login('actor-b@example.test', 'synthetic-password') })
    expect(screen.queryByText('synthetic-actor-a-secret')).toBeNull()
    expect(screen.queryByRole('dialog', { name: '新建连接凭据' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新建凭据' }))
    await waitFor(() => expect((screen.getByLabelText('凭据名称') as HTMLInputElement).value).toBe(''))
    expect((screen.getByLabelText('密钥内容') as HTMLInputElement).value).toBe('')
    expect(screen.queryByText('synthetic-actor-a-secret')).toBeNull()
    fireEvent.change(screen.getByLabelText('凭据名称'), { target: { value: 'Actor B draft' } })
    fireEvent.change(screen.getByLabelText('密钥内容'), { target: { value: 'synthetic-actor-b-secret' } })
    await waitFor(() => expect(screen.getByRole('button', { name: '保存凭据' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '保存凭据' }))
    await screen.findByText('连接凭据已创建并关联。')
    expect(transport.writes).toHaveLength(2)
    expect(transport.writes[1]).toMatchObject({ owner: 'actor-b', secret: 'synthetic-actor-b-secret' })
    expect(transport.writes[1].key).not.toBe(transport.writes[0].key)
    expect(storage).not.toHaveBeenCalled()
  })
  it('really retries a failed first subscription list without turning the error into a false empty state', async () => {
    const value = api(), account = { ...metadata, provider: 'codex' as const, status: 'unverified' as const }
    const list = vi.spyOn(value, 'subscriptionAccounts').mockRejectedValueOnce(new Error('暂时无法读取列表。')).mockResolvedValue({ entries: [account], limits })
    render(<SubscriptionAccounts api={value} active navigation={null} onDirtyChange={vi.fn()} />)
    await screen.findByText('暂时无法读取列表。')
    fireEvent.click(screen.getByRole('button', { name: '重新载入' }))
    await screen.findByRole('button', { name: '编辑' })
    expect(list).toHaveBeenCalledTimes(2)
  })
  it('keeps edits after a detail failure until the user explicitly discards them before retrying', async () => {
    const value = api(), account = { ...metadata, provider: 'codex' as const, status: 'unverified' as const }
    vi.spyOn(value, 'subscriptionAccounts').mockResolvedValue({ entries: [account], limits })
    const detail = vi.spyOn(value, 'subscriptionAccount').mockRejectedValueOnce(new Error('详情读取失败。')).mockResolvedValue({ ...account, notes: 'Remote notes' })
    render(<SubscriptionAccounts api={value} active navigation={null} onDirtyChange={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }))
    await screen.findByText('详情读取失败。')
    fireEvent.change(screen.getByLabelText('账号名称'), { target: { value: 'Unsaved despite failed detail' } })
    fireEvent.click(screen.getByRole('button', { name: '重新载入' }))
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect((screen.getByLabelText('账号名称') as HTMLInputElement).value).toBe('Unsaved despite failed detail')
    expect(detail).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '重新载入' }))
    fireEvent.click(screen.getByRole('button', { name: '放弃并重新载入' }))
    await screen.findByDisplayValue('Private')
    expect(detail).toHaveBeenCalledTimes(2)
  })
  it('registers external SSH metadata without opening a Node execution view and guards unsaved navigation', async () => {
    const value = api(), onNodeSelect = vi.fn(), onDirtyChange = vi.fn()
    vi.spyOn(value, 'deviceResources').mockResolvedValue({ entries: [], limits })
    vi.spyOn(value, 'credentials').mockResolvedValue({ entries: [], limits })
    const create = vi.spyOn(value, 'createDeviceResource').mockResolvedValue({ ...metadata, type: 'ssh', endpoint: 'ssh://example.test:22' })
    vi.spyOn(value, 'deviceResource').mockResolvedValue({ ...metadata, type: 'ssh', endpoint: 'ssh://example.test:22', notes: '' })
    render(<DeviceWorkspace api={value} active machines={[]} resource={{ kind: 'machines' }} onNodeSelect={onNodeSelect} onDirtyChange={onDirtyChange}>{() => <main>Node content</main>}</DeviceWorkspace>)
    fireEvent.click(screen.getAllByRole('button', { name: '添加设备' })[0])
    fireEvent.click(screen.getByRole('menuitem', { name: '登记连接设备' }))
    const dialog = await screen.findByRole('dialog', { name: '登记连接设备' })
    fireEvent.change(within(dialog).getByLabelText('设备名称'), { target: { value: 'Private' } })
    fireEvent.change(within(dialog).getByLabelText('连接端点'), { target: { value: 'example.test:22' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'ssh://example.test:22', type: 'ssh' }), expect.any(AbortSignal)))
    expect(onNodeSelect).not.toHaveBeenCalled()
    expect(screen.queryByText('在线')).toBeNull()
    expect(onDirtyChange).toHaveBeenCalledWith(true)
  })
  it('keeps saved secrets masked, preserves multi-line replacements, and clears them after confirmed save', async () => {
    const value = api(), changed = vi.fn()
    vi.spyOn(value, 'credentials').mockResolvedValue({ entries: [credential], limits })
    vi.spyOn(value, 'credential').mockResolvedValue({ ...credential, notes: '' })
    const reveal = vi.spyOn(value, 'revealCredential').mockResolvedValue('saved-native-secret')
    const save = vi.spyOn(value, 'saveCredential').mockResolvedValue({ ...credential, version: 4 })
    render(<DeviceCredentials api={value} active credentialId={credential.id} onSelect={vi.fn()} onDirtyChange={changed} />)
    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    await screen.findByDisplayValue('Private')
    expect(reveal).not.toHaveBeenCalled()
    expect(screen.queryByText('saved-native-secret')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: '显示已保存密钥' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '显示已保存密钥' }))
    fireEvent.click(screen.getByRole('button', { name: '确认显示' }))
    await screen.findByText('saved-native-secret')
    const multiline = '-----BEGIN KEY-----\nline one\nline two\n-----END KEY-----\n'
    fireEvent.change(screen.getByLabelText('替换密钥（留空保留）'), { target: { value: multiline } })
    expect((screen.getByLabelText('替换密钥（留空保留）') as HTMLTextAreaElement).value).toBe(multiline)
    fireEvent.click(screen.getByRole('button', { name: '保存凭据' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(credential.id, expect.objectContaining({ secret: multiline }), credential.version, expect.any(AbortSignal)))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑连接凭据' })).toBeNull())
    expect(screen.queryByText('saved-native-secret')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    await screen.findByRole('dialog', { name: '编辑连接凭据' })
    expect((screen.getByLabelText('替换密钥（留空保留）') as HTMLTextAreaElement).value).toBe('')
  })
  it('ignores a deferred reveal when the device view is hidden', async () => {
    const value = api(), response = deferred<string>()
    vi.spyOn(value, 'credentials').mockResolvedValue({ entries: [credential], limits })
    vi.spyOn(value, 'credential').mockResolvedValue({ ...credential, notes: '' })
    const reveal = vi.spyOn(value, 'revealCredential').mockReturnValue(response.promise)
    const props = { api: value, active: true, credentialId: credential.id, onSelect: vi.fn(), onDirtyChange: vi.fn() }
    const view = render(<DeviceCredentials {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    await screen.findByDisplayValue('Private')
    await waitFor(() => expect(screen.getByRole('button', { name: '显示已保存密钥' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '显示已保存密钥' }))
    fireEvent.click(screen.getByRole('button', { name: '确认显示' }))
    await waitFor(() => expect(reveal).toHaveBeenCalledOnce())
    view.rerender(<DeviceCredentials {...props} active={false} />)
    await act(async () => response.resolve('late-private-secret'))
    view.rerender(<DeviceCredentials {...props} />)
    expect(screen.queryByText('late-private-secret')).toBeNull()
  })
  it('keeps subscription drafts on CAS conflict and module hide without fake login claims', async () => {
    const value = api(), account = { ...metadata, provider: 'codex' as const, email: 'person@example.test', plan: 'Pro', status: 'unverified' as const }
    vi.spyOn(value, 'subscriptionAccounts').mockResolvedValue({ entries: [account], limits })
    vi.spyOn(value, 'subscriptionAccount').mockResolvedValue({ ...account, notes: '' })
    const update = vi.spyOn(value, 'updateSubscriptionAccount').mockRejectedValue(new ApiError('版本已变化。', 409, 'RESOURCE_CHANGED'))
    const props = { api: value, active: true, navigation: <span>Categories</span>, onDirtyChange: vi.fn() }
    const view = render(<SubscriptionAccounts {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }))
    await screen.findByDisplayValue('Private')
    fireEvent.change(screen.getByLabelText('订阅方案（可选）'), { target: { value: 'Edited plan' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('版本已变化。')
    expect(update).toHaveBeenCalledWith(account.id, expect.objectContaining({ expectedVersion: 3, plan: 'Edited plan' }), expect.any(AbortSignal))
    view.rerender(<SubscriptionAccounts {...props} active={false} />)
    view.rerender(<SubscriptionAccounts {...props} />)
    expect((screen.getByLabelText('订阅方案（可选）') as HTMLInputElement).value).toBe('Edited plan')
    expect(screen.queryByText('当前账号')).toBeNull()
  })
  it('filters configuration semantics without relabelling JSON as Skill', async () => {
    const value = api()
    vi.spyOn(value, 'configurations').mockResolvedValue({ configurations: [{ ...metadata, kind: 'json', category: 'mcp', filename: 'mcp.json', size: 2 }, { ...metadata, id: 'skill', name: 'My skill', kind: 'skill', filename: 'SKILL.md', size: 1 }], limits })
    render(<LibraryWorkspace api={value} kind="configuration" category="mcp" active machines={[]} sessions={[]} events={{}} />)
    expect(await screen.findByRole('treeitem', { name: 'Private' })).toBeTruthy()
    expect(screen.queryByRole('treeitem', { name: 'My skill' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新增MCP' }))
    expect(screen.queryByLabelText('配置文件名')).toBeNull()
    fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: 'MCP config' } })
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: '{}' } })
    const create = vi.spyOn(value, 'createConfiguration').mockResolvedValue({ ...metadata, name: 'MCP config', category: 'mcp', kind: 'json', filename: 'mcp.json', size: 2 })
    vi.spyOn(value, 'configuration').mockResolvedValue({ ...metadata, name: 'MCP config', category: 'mcp', kind: 'json', filename: 'mcp.json', size: 2, content: '{}' })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ category: 'mcp', kind: 'json', filename: 'mcp.json' })))
  })
})
