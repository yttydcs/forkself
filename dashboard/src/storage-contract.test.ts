import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseMachine, PlatformApi, storageContentUrl, storageMirrorUrl, storageWebdavUrl } from './api'
import { parseCloudSkillDetailResponse, parseCloudSkillSummary } from './cloud-skill-contract'
import {
  normalizeStoragePath,
  parseStorageDirectoryListing,
  parseStorageDriverDescriptor,
  parseStorageOverview,
  StorageContractError,
} from './storage-contract'
import type { StorageUploadOptions } from './storage-contract'
import { extractDroppedEntries, extractFileListEntries, StorageUploadQueue } from './storage-upload-queue'
import type { MessageInput } from './types'

const origin = 'https://controller.example.test'
const timestamp = '2026-12-05T00:00:00Z'
const dates = { createdAt: timestamp, updatedAt: timestamp }
const owner = { ownerId: 'user_1', scope: 'personal', ...dates }
const volume = {
  ...owner, id: 'vol_1', kind: 'personal_volume', slug: 'home', name: 'Home', rootImplId: 'impl_1',
  rootSubpath: '/', mounts: null, writable: true, webdavPath: '/dav/home/',
}
const path = '/文件夹/a #+?.md'
const entry = { name: 'a #+?.md', path, isDir: false, size: 8, mtime: timestamp, etag: 'v1', previewKind: 'markdown', editableText: true }
const device = { ...owner, id: 'dev_1', name: 'Cloud', driver: 'future_cloud', status: 'online', config: { bucket: 'work' }, secretSet: { token: true } }
const policy = { ...owner, id: 'pol_1', name: 'Pooled', deviceIds: [device.id], aggregation: 'most_free', minTotalReplicas: 1, rules: null }
const implementation = { ...owner, id: 'impl_1', name: 'Virtual', policyId: policy.id, dirMode: 'virtual' }
const mirror = { ...owner, id: 'mirror_1', slug: 'release', title: 'Release', volumeId: volume.id, basePath: '/', visibility: 'public', enabled: false }
const driver = {
  id: 'future_cloud', name: 'New cloud', category: 'cloud_drive', description: '',
  capabilities: { nativeDir: true, rangeRead: false, streamingWrite: true, directRedirect: false, quotaReport: false },
  fields: [{ key: 'flag', label: 'Flag', type: 'boolean', defaultValue: false }, { key: 'mode', label: 'Mode', type: 'select', options: [{ value: 'a', label: 'A' }] }],
}
const nodeStorage = {
  dataRoot: 'D:\\node-data', workspaceDir: 'D:\\node-data\\workspaces', storageDir: 'D:\\node-data\\storage',
  cacheDir: 'D:\\node-data\\cache', allowedRoots: ['D:\\node-data'], totalBytes: 1000, freeBytes: 0,
}
const machine = { id: 'node', name: 'Node', os: 'windows', arch: 'amd64', version: '', instanceId: 'i', capacity: 1,
  roots: [], harnesses: [], lastSeen: timestamp, online: true, revoked: false }
const storageBinding = { volumeId: volume.id, path: '/skill' }
const skill = { ...owner, id: 'skill_1', name: 'Deploy', slug: 'deploy', version: 1, size: 0, files: [], storageBinding }
const binding = { skillId: skill.id, slug: skill.slug, name: skill.name }
const auth = { user: { id: 'user_1', email: 'user@example.test', name: 'User', isSiteAdmin: true }, csrfToken: 'storage-csrf' }

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('storage contract', () => {
  it('parses future driver IDs, typed configuration, and empty Go collections', () => {
    expect(parseStorageDriverDescriptor(driver)).toMatchObject(driver)
    const overview = parseStorageOverview({
      isSiteAdmin: false, volumes: [volume], devices: [{ ...device, quota: { freeBytes: 0, totalBytes: 30_000_000_000_000 } }],
      policies: [policy], implementations: [implementation], mirrors: null, webdavRootUrl: '/dav/',
    })
    expect(overview).toMatchObject({
      isSiteAdmin: false, volumes: [{ mounts: [] }], devices: [{ ...device, quota: { freeBytes: 0 } }],
      policies: [{ rules: [] }], implementations: [implementation], mirrors: [],
    })
  })

  it('parses mount, replica, and skill metadata and rejects invalid sizes', () => {
    const metadata = { isMountPoint: true, mountImplId: 'impl_2', replicaSummary: { synced: 1, target: 2, status: 'syncing' }, skillBinding: binding }
    const listing = { volume, path: '/', entries: [{ ...entry, ...metadata }], parentSkillBinding: binding }
    expect(parseStorageDirectoryListing(listing)).toMatchObject({ entries: [{ ...entry, ...metadata }], parentSkillBinding: binding })
    expect(() => parseStorageDirectoryListing({ ...listing, entries: [{ ...entry, size: -1 }] })).toThrow(StorageContractError)
    expect(() => parseStorageDirectoryListing({ ...listing, entries: {} })).toThrow(/entries/)
  })

  it('keeps legacy machine and skill payloads compatible and parses optional storage data', () => {
    expect(parseMachine(machine)).not.toHaveProperty('storage')
    expect(parseMachine({ ...machine, storage: null })).not.toHaveProperty('storage')
    expect(parseMachine({ ...machine, nodeStorage: true, storage: nodeStorage, storageRelay: { connected: false } })).toMatchObject({
      nodeStorage: true, storage: nodeStorage, storageRelay: { connected: false },
    })
    expect(parseCloudSkillSummary({ ...skill, storageBinding: null })).not.toHaveProperty('storageBinding')
    expect(parseCloudSkillSummary(skill).storageBinding).toEqual(storageBinding)
    expect(parseCloudSkillDetailResponse({ skill }).storageBinding).toEqual(storageBinding)
  })

  it('encodes VFS query paths and individual URL segments', () => {
    const url = new URL(storageContentUrl(`${origin}/`, 'vol/a', path, true))
    expect(url.pathname).toBe('/api/v1/storage/volumes/vol%2Fa/content')
    expect(url.searchParams.get('path')).toBe(path)
    expect(url.searchParams.get('inline')).toBe('1')
    expect(storageWebdavUrl(`${origin}/`)).toBe(`${origin}/dav/`)
    expect(storageWebdavUrl(origin, 'my share')).toBe(`${origin}/dav/my%20share/`)
    expect(storageMirrorUrl(origin, 'release')).toBe(`${origin}/mirrors/release/`)
    expect(storageMirrorUrl(origin, 'release', '/a b/版本 #/')).toBe(`${origin}/mirrors/release/a%20b/%E7%89%88%E6%9C%AC%20%23/`)
    expect(normalizeStoragePath('base\\nested/.././file')).toBe('/base/file')
    expect(() => normalizeStoragePath('/../file')).toThrow()
  })
})

describe('PlatformApi storage', () => {
  it('uses the scoped routes, parses results, and passes through drive file references', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    const api = new PlatformApi(origin)
    const expectRequest = async (route: string, method: string, response: unknown, request: () => Promise<unknown>, body?: unknown) => {
      fetch.mockResolvedValueOnce(Response.json(response))
      const result = await request()
      expect(fetch).toHaveBeenLastCalledWith(`${origin}/api/v1${route}`, expect.objectContaining({
        method, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'include',
      }))
      return result
    }

    await expectRequest('/storage/drivers', 'GET', { drivers: [driver] }, () => api.storageDrivers())
    await expectRequest('/storage/overview', 'GET', {
      isSiteAdmin: true, volumes: [volume], devices: [device], policies: [policy], implementations: [implementation], mirrors: [mirror], webdavRootUrl: '/dav/',
    }, () => api.storageOverview())
    await expectRequest('/storage/devices?scope=global', 'GET', { devices: [] }, () => api.storageDevices('global'))
    const deviceInput = { scope: 'personal' as const, name: device.name, driver: device.driver, secrets: { refreshToken: 'token' } }
    await expectRequest('/storage/devices', 'POST', { device }, () => api.createStorageDevice(deviceInput), deviceInput)
    await expectRequest('/storage/devices/dev%2F1', 'POST', { device }, () => api.updateStorageDevice('dev/1', { name: 'Cloud' }), { name: 'Cloud' })
    await expectRequest('/storage/devices/dev_1/delete', 'POST', { ok: true }, () => api.deleteStorageDevice(device.id), {})
    await expectRequest('/storage/devices/dev_1/test', 'POST', { device }, () => api.testStorageDevice(device.id), {})
    const authorize = { clientId: 'client', redirectUri: `${origin}/callback` }
    const exchange = { ...authorize, clientSecret: 'secret', code: 'code' }
    await expectRequest('/storage/oauth/google/authorize-url', 'POST', { url: 'https://accounts.google.com/' }, () => api.googleDriveAuthorizeUrl(authorize), authorize)
    await expectRequest('/storage/oauth/google/exchange', 'POST', { refreshToken: 'refresh', accessToken: 'access' }, () => api.googleDriveExchangeCode(exchange), exchange)

    await expectRequest('/storage/policies?scope=personal', 'GET', { policies: [policy] }, () => api.storagePolicies('personal'))
    const policyInput = { scope: 'personal' as const, name: 'Pooled', deviceIds: [device.id], aggregation: 'most_free' as const, minTotalReplicas: 1 }
    await expectRequest('/storage/policies', 'POST', { policy }, () => api.createStoragePolicy(policyInput), policyInput)
    await expectRequest('/storage/policies/pol_1', 'POST', { policy }, () => api.updateStoragePolicy(policy.id, { name: 'Pooled' }), { name: 'Pooled' })
    await expectRequest('/storage/policies/pol_1/delete', 'POST', { ok: true }, () => api.deleteStoragePolicy(policy.id), {})
    await expectRequest('/storage/policies/pol_1/sync', 'POST', { ok: true }, () => api.syncStoragePolicy(policy.id), {})

    await expectRequest('/storage/implementations', 'GET', { implementations: [implementation] }, () => api.storageImplementations())
    const implementationInput = { scope: 'personal' as const, name: 'Virtual', policyId: policy.id, dirMode: 'virtual' as const }
    await expectRequest('/storage/implementations', 'POST', { implementation }, () => api.createStorageImplementation(implementationInput), implementationInput)
    await expectRequest('/storage/implementations/impl_1', 'POST', { implementation }, () => api.updateStorageImplementation(implementation.id, { name: 'Virtual' }), { name: 'Virtual' })
    await expectRequest('/storage/implementations/impl_1/delete', 'POST', { ok: true }, () => api.deleteStorageImplementation(implementation.id), {})

    await expectRequest('/storage/volumes', 'GET', { volumes: [volume] }, () => api.storageVolumes())
    const volumeInput = { slug: 'home', name: 'Home', rootImplId: implementation.id }
    await expectRequest('/storage/volumes', 'POST', { volume }, () => api.createStorageVolume(volumeInput), volumeInput)
    await expectRequest('/storage/volumes/vol_1', 'POST', { volume }, () => api.updateStorageVolume(volume.id, { name: 'Home' }), { name: 'Home' })
    await expectRequest('/storage/volumes/vol_1/delete', 'POST', { ok: true }, () => api.deleteStorageVolume(volume.id), {})
    const query = new URLSearchParams({ path })
    await expectRequest(`/storage/volumes/vol_1/entries?${query}`, 'GET', { volume, path, entries: [entry] }, () => api.storageEntries(volume.id, path))
    await expectRequest('/storage/volumes/vol_1/mkdir', 'POST', { ok: true }, () => api.storageMkdir(volume.id, '/folder'), { path: '/folder' })
    const edit = { path, content: '', expectedEtag: 'v1' }
    await expectRequest(`/storage/volumes/vol_1/text?${query}`, 'GET', { ...edit, size: 0, mtime: timestamp }, () => api.storageReadText(volume.id, path))
    const written = await expectRequest('/storage/volumes/vol_1/text', 'PUT', { entry }, () => api.storageWriteText(volume.id, edit), edit)
    expect(written).toMatchObject(entry)
    const move = { fromPath: path, toPath: '/new.md', copy: true, overwrite: false }
    await expectRequest('/storage/volumes/vol_1/move', 'POST', { ok: true }, () => api.storageMove(volume.id, move), move)
    await expectRequest('/storage/volumes/vol_1/delete', 'POST', { ok: true }, () => api.storageDelete(volume.id, '/folder', true), { path: '/folder', recursive: true })

    await expectRequest('/storage/mirrors', 'GET', { mirrors: [mirror] }, () => api.storageMirrors())
    const mirrorInput = { slug: 'release', title: 'Release', volumeId: volume.id, basePath: '/', visibility: 'public' as const, enabled: false }
    await expectRequest('/storage/mirrors', 'POST', { mirror }, () => api.createStorageMirror(mirrorInput), mirrorInput)
    await expectRequest('/storage/mirrors/mirror_1', 'POST', { mirror }, () => api.updateStorageMirror(mirror.id, { enabled: true }), { enabled: true })
    await expectRequest('/storage/mirrors/mirror_1/delete', 'POST', { ok: true }, () => api.deleteStorageMirror(mirror.id), {})

    const register = { path: '/skill', slug: 'deploy', name: 'Deploy', createSkillMdIfMissing: true }
    const registered = await expectRequest('/storage/volumes/vol_1/register-skill', 'POST', { skill }, () => api.registerStorageSkill(volume.id, register), register)
    expect(registered).toMatchObject({ storageBinding })
    const message: MessageInput = { text: 'Read this file', references: [{ kind: 'drive_file', id: `${volume.id}:${path}` }] }
    await expectRequest('/sessions/s1/messages', 'POST', { commandId: 'cmd_1' }, () => api.sendMessage('s1', message), message)
  })

  it('uploads the original Blob using fetch with cookie credentials, CSRF and the expected media type', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async url =>
      String(url).endsWith('/auth/me') ? Response.json(auth) : Response.json({ entry }))
    vi.stubGlobal('fetch', fetch)
    const api = new PlatformApi(origin)
    expect((await api.me()).user.isSiteAdmin).toBe(true)
    const blob = new Blob([new Uint8Array([1, 2, 3])])
    await expect(api.uploadStorageFile(volume.id, path, blob, { overwrite: true })).resolves.toMatchObject(entry)
    const [url, request] = fetch.mock.lastCall!
    expect(new URL(String(url)).searchParams.get('path')).toBe(path)
    expect(new URL(String(url)).searchParams.get('overwrite')).toBe('true')
    expect(request).toMatchObject({ method: 'PUT', credentials: 'include', headers: { 'X-CSRF-Token': auth.csrfToken, 'Content-Type': 'application/octet-stream' } })
    expect(request?.body).toBe(blob)
  })

  it('reports actual XHR byte progress, aborts the request, and preserves HTTP conflict errors', async () => {
    class UploadRequest extends EventTarget {
      readonly upload = new EventTarget()
      status = 0
      responseText = ''
      withCredentials = false
      open = vi.fn()
      setRequestHeader = vi.fn()
      send = vi.fn()
      abort = vi.fn(() => { this.dispatchEvent(new Event('abort')) })
    }
    const xhr = new UploadRequest()
    const abortableXhr = new UploadRequest()
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(auth))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('XMLHttpRequest', vi.fn(function () { return abortableXhr }).mockImplementationOnce(function () { return xhr }))
    const api = new PlatformApi(origin)
    await api.me()
    const blob = new Blob(['12345678'], { type: 'text/plain' })
    const onProgress = vi.fn()
    const first = api.uploadStorageFile(volume.id, path, blob, { onProgress })
    await vi.waitFor(() => expect(xhr.send).toHaveBeenCalledWith(blob))
    expect(xhr.open).toHaveBeenCalledWith('PUT', expect.stringContaining('/api/v1/storage/volumes/vol_1/upload?'))
    expect(xhr.withCredentials).toBe(true)
    expect(xhr.setRequestHeader).toHaveBeenCalledWith('X-CSRF-Token', auth.csrfToken)
    expect(xhr.setRequestHeader).toHaveBeenCalledWith('Content-Type', 'text/plain')
    xhr.upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: 3, total: 8 }))
    expect(onProgress).toHaveBeenCalledWith(3, 8)
    xhr.status = 409
    xhr.responseText = JSON.stringify({ error: { code: 'ALREADY_EXISTS', message: 'File exists.' } })
    xhr.dispatchEvent(new Event('load'))
    await expect(first).rejects.toMatchObject({ status: 409, code: 'ALREADY_EXISTS', message: 'File exists.' })

    const controller = new AbortController()
    const second = api.uploadStorageFile(volume.id, path, blob, { onProgress, signal: controller.signal })
    await vi.waitFor(() => expect(abortableXhr.send).toHaveBeenCalledWith(blob))
    const rejection = expect(second).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejection
    expect(abortableXhr.abort).toHaveBeenCalledOnce()
  })

  it('returns binary content and maps malformed storage replies to INVALID_RESPONSE', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([0, 128, 255])))
      .mockResolvedValueOnce(Response.json({ drivers: [null] }))
    vi.stubGlobal('fetch', fetch)
    const api = new PlatformApi(origin)
    expect((await api.storageContentBlob(volume.id, path)).size).toBe(3)
    expect(fetch.mock.calls[0]).toEqual([storageContentUrl(origin, volume.id, path), expect.objectContaining({ credentials: 'include' })])
    await expect(api.storageDrivers()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })
})

describe('storage upload queue', () => {
  const file = new File(['abcd'], 'file.txt')

  it('uses nested paths, limits concurrency, reports speed, and supports queued and active cancellation and retry', async () => {
    const requests: { path: string; options: StorageUploadOptions; resolve: () => void; reject: (error: Error) => void }[] = []
    const uploadStorageFile = vi.fn((_volumeId: string, path: string, _file: File, options: StorageUploadOptions) =>
      new Promise<void>((resolve, reject) => { requests.push({ path, options, resolve, reject }) }))
    const queue = new StorageUploadQueue({ uploadStorageFile })
    const listener = vi.fn()
    const unsubscribe = queue.subscribe(listener)
    const now = vi.spyOn(performance, 'now').mockReturnValue(100)
    const ids = queue.enqueue('vol_1', '/base//', ['a', 'b', 'c', 'd', 'e'].map(folder => ({ file, relativePath: `${folder}/file.txt` })))
    await Promise.resolve()
    expect(requests.map(request => request.path)).toEqual(['/base/a/file.txt', '/base/b/file.txt', '/base/c/file.txt'])
    expect(queue.getSnapshot().map(item => item.status)).toEqual(['uploading', 'uploading', 'uploading', 'queued', 'queued'])
    now.mockReturnValue(600)
    requests[0].options.onProgress?.(2, 4)
    expect(queue.getSnapshot()[0]).toMatchObject({ loaded: 2, total: 4, bytesPerSecond: 4 })

    expect(queue.cancel(ids[3])).toBe(true)
    expect(queue.cancel(ids[0])).toBe(true)
    expect(requests[0].options.signal?.aborted).toBe(true)
    expect(queue.retry(ids[0], { overwrite: true })).toBe(true)
    expect(requests).toHaveLength(3)
    requests[0].reject(new Error('aborted'))
    requests[1].reject(new Error('File exists.'))
    requests[2].resolve()
    await vi.waitFor(() => expect(requests).toHaveLength(5))
    expect(requests[3].path).toBe('/base/e/file.txt')
    expect(requests[4]).toMatchObject({ path: '/base/a/file.txt', options: { overwrite: true } })
    expect(queue.getSnapshot()[1]).toMatchObject({ status: 'failed', error: 'File exists.' })
    expect(queue.getSnapshot()[2]).toMatchObject({ status: 'completed', loaded: 4 })
    expect(queue.getSnapshot()[3]).toMatchObject({ status: 'cancelled' })
    expect(queue.retry(ids[1])).toBe(true)
    await vi.waitFor(() => expect(requests).toHaveLength(6))
    expect(queue.getSnapshot()[1]).toMatchObject({ status: 'uploading', loaded: 0, error: undefined })
    requests.slice(3).forEach(request => request.resolve())
    await vi.waitFor(() => expect(queue.getSnapshot()[0].status).toBe('completed'))
    expect(listener).toHaveBeenCalled()
    unsubscribe()
    expect(queue.remove(ids[0])).toBe(true)
    expect(queue.getSnapshot().some(item => item.id === ids[0])).toBe(false)
  })

  it('prevents path escape and keeps pending files associated with their original account', async () => {
    const uploadStorageFile = vi.fn(() => Promise.resolve())
    const api = { identityKey: 'user-1', uploadStorageFile }
    const queue = new StorageUploadQueue(api, 1)
    expect(() => queue.enqueue('vol_1', '/base', [{ file, relativePath: '../file.txt' }])).toThrow()
    expect(queue.getSnapshot()).toEqual([])
    const [id] = queue.enqueue('vol_1', '/', [{ file, relativePath: 'file.txt' }])
    api.identityKey = 'user-2'
    await vi.waitFor(() => expect(queue.getSnapshot()[0].status).toBe('failed'))
    expect(uploadStorageFile).not.toHaveBeenCalled()
    expect(queue.retry(id)).toBe(false)
  })

  it('walks all directory batches and preserves the selected folder root', async () => {
    const fileEntry = {
      name: file.name, isFile: true, isDirectory: false, file: (callback: (file: File) => void) => callback(file),
    }
    const directory = (name: string, batches: unknown[][]) => ({
      name, isFile: false, isDirectory: true,
      createReader: () => ({ readEntries: (callback: (entries: unknown[]) => void) => callback(batches.shift() ?? []) }),
    })
    const folder = directory('bundle', [[fileEntry], [directory('nested', [[fileEntry]])]])
    const drop = { items: [{ kind: 'file', webkitGetAsEntry: () => folder }, { kind: 'file', getAsFile: () => file }], files: [] }
    expect(await extractDroppedEntries(drop as unknown as DataTransfer)).toEqual([
      { file, relativePath: 'bundle/file.txt' }, { file, relativePath: 'bundle/nested/file.txt' }, { file, relativePath: 'file.txt' },
    ])
    const folderFile = new File(['a'], 'x.txt')
    Object.defineProperty(folderFile, 'webkitRelativePath', { value: 'bundle/sub/x.txt' })
    const files = [folderFile, file] as unknown as FileList
    const expected = [{ file: folderFile, relativePath: 'bundle/sub/x.txt' }, { file, relativePath: 'file.txt' }]
    expect(extractFileListEntries(files)).toEqual(expected)
    expect(await extractDroppedEntries({ items: [], files } as unknown as DataTransfer)).toEqual(expected)
  })
})
