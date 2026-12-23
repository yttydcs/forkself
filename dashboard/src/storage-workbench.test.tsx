import { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi, storageContentUrl } from './api'
import type { CloudSkillDetail } from './cloud-skill-contract'
import { MachineView } from './machine-view'
import { MemoryWorkspace } from './memory-workspace'
import type { MemoryLimits, MemoryScopeInfo } from './memory-contract'
import type {
  MirrorPublication,
  StorageDevice,
  StorageDriverDescriptor,
  StorageEntry,
  StorageImplementation,
  StorageOverview,
  StoragePolicy,
  StorageVolume,
} from './storage-contract'
import type { Machine, Project } from './types'

vi.mock('./content-editor', () => ({
  ContentEditor: ({
    value,
    onChange,
    disabled,
    readOnly,
    onSave,
    format,
    'aria-label': label,
  }: {
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    readOnly?: boolean
    onSave?: () => void
    format: string
    'aria-label'?: string
  }) => {
    const [preview, setPreview] = useState(false)
    return (
      <div data-editor-format={format}>
        <textarea
          aria-label={label ?? '文件内容'}
          readOnly={readOnly || disabled}
          value={value}
          onChange={(e) => {
            if (!readOnly && !disabled) onChange(e.target.value)
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              if (!readOnly && !disabled) onSave?.()
            }
          }}
        />
        <button type="button" onClick={() => setPreview((v) => !v)}>切换预览</button>
        {preview ? <div role="region" aria-label="Markdown 预览">{value}</div> : null}
      </div>
    )
  },
}))

const ts = '2026-12-05T08:00:00Z'
const memLimits: MemoryLimits = { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 }
const memScopes: MemoryScopeInfo[] = [
  { scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 },
]
const projectsFixture: Project[] = [
  { id: 'proj_alpha', name: 'Alpha 协作', ownerId: 'user_1', createdAt: ts, updatedAt: ts, myRole: 'owner' },
]

const nodeMachine: Machine = {
  id: 'mach_workstation',
  ownerId: 'user_1',
  name: '工作室主机',
  os: 'windows',
  arch: 'amd64',
  version: '2.0.0',
  instanceId: 'inst_1',
  capacity: 4,
  roots: ['D:\\node-data\\workspaces'],
  harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true } }],
  lastSeen: ts,
  online: true,
  revoked: false,
  nodeStorage: true,
  storageRelay: { connected: true },
  storage: {
    dataRoot: 'D:\\node-data',
    workspaceDir: 'D:\\node-data\\workspaces',
    storageDir: 'D:\\node-data\\storage',
    cacheDir: 'D:\\node-data\\cache',
    allowedRoots: ['D:\\node-data', 'E:\\media-share'],
    totalBytes: 2_000_000_000_000,
    freeBytes: 1_200_000_000_000,
  },
}

const gdriveDevice: StorageDevice = {
  id: 'dev_gdrive_30tb',
  scope: 'personal',
  ownerId: 'user_1',
  name: '我的 Google 30TB 网盘',
  driver: 'google_drive',
  config: { rootFolderPath: '/AIBuilder-Storage', qpsLimit: 2 },
  secretSet: { clientSecret: true, refreshToken: true },
  status: 'online',
  quota: { totalBytes: 30_000_000_000_000, usedBytes: 1_500_000_000_000, freeBytes: 28_500_000_000_000 },
  createdAt: ts,
  updatedAt: ts,
}

const globalLocalDevice: StorageDevice = {
  id: 'dev_global_default',
  scope: 'global',
  ownerId: 'user_1',
  name: '默认平台本地存储',
  driver: 'local_fs',
  config: { rootPath: '/srv/storage/global-default' },
  secretSet: {},
  status: 'online',
  isSystemDefault: true,
  quota: { totalBytes: 4_000_000_000_000, usedBytes: 800_000_000_000, freeBytes: 3_200_000_000_000 },
  createdAt: ts,
  updatedAt: ts,
}

const personalPolicy: StoragePolicy = {
  id: 'pol_personal_1',
  scope: 'personal',
  ownerId: 'user_1',
  name: '高速盘 + 30TB 云冷备',
  deviceIds: ['dev_gdrive_30tb'],
  aggregation: 'single',
  minTotalReplicas: 1,
  rules: [
    { id: 'rule_1', name: 'Google 30TB 冷备', deviceIds: ['dev_gdrive_30tb'], minReplicas: 1, writeMode: 'async' },
  ],
  health: { onlineDevices: 1, totalDevices: 1, pendingReplicas: 0, failedReplicas: 0 },
  createdAt: ts,
  updatedAt: ts,
}

const personalImpl: StorageImplementation = {
  id: 'impl_personal_1',
  scope: 'personal',
  ownerId: 'user_1',
  name: '个人虚拟目录',
  policyId: 'pol_personal_1',
  dirMode: 'virtual',
  createdAt: ts,
  updatedAt: ts,
}

const globalImpl: StorageImplementation = {
  id: 'impl_global_root',
  scope: 'global',
  ownerId: 'user_1',
  name: '全局根存储实现',
  policyId: 'pol_global_default',
  dirMode: 'native',
  isSystemDefault: true,
  createdAt: ts,
  updatedAt: ts,
}

const homeVolume: StorageVolume = {
  id: 'vol_home_user_1',
  kind: 'allocated_home',
  scope: 'personal',
  ownerId: 'user_1',
  slug: 'home',
  name: '平台个人空间',
  rootImplId: 'impl_global_root',
  rootSubpath: '/users/admin_001',
  mounts: [],
  writable: true,
  webdavPath: '/dav/home/',
  quota: { totalBytes: 4_000_000_000_000, usedBytes: 800_000_000_000, freeBytes: 3_200_000_000_000 },
  createdAt: ts,
  updatedAt: ts,
}

const personalVolume: StorageVolume = {
  id: 'vol_personal_media',
  kind: 'personal_volume',
  scope: 'personal',
  ownerId: 'user_1',
  slug: 'media-vault',
  name: '30TB 私人媒体库',
  rootImplId: 'impl_personal_1',
  rootSubpath: '/',
  mounts: [],
  writable: true,
  webdavPath: '/dav/media-vault/',
  createdAt: ts,
  updatedAt: ts,
}

const projectVolume: StorageVolume = {
  id: 'vol_project_alpha',
  kind: 'project_shared',
  scope: 'project',
  ownerId: 'user_1',
  projectId: 'proj_alpha',
  slug: 'project-alpha',
  name: 'Alpha 协作',
  rootImplId: 'impl_global_root',
  rootSubpath: '/projects/alpha',
  mounts: [],
  writable: true,
  webdavPath: '/dav/project-alpha/',
  createdAt: ts,
  updatedAt: ts,
}

const globalRootVolume: StorageVolume = {
  id: 'vol_global_root',
  kind: 'global_root',
  scope: 'global',
  ownerId: 'user_1',
  slug: 'global-root',
  name: '全局根空间',
  rootImplId: 'impl_global_root',
  rootSubpath: '/',
  mounts: [],
  writable: true,
  webdavPath: '/dav/global-root/',
  createdAt: ts,
  updatedAt: ts,
}

const sampleMirror: MirrorPublication = {
  id: 'mir_releases',
  scope: 'personal',
  ownerId: 'user_1',
  slug: 'releases',
  title: '工具发布镜像站',
  volumeId: 'vol_home_user_1',
  basePath: '/releases',
  visibility: 'public',
  enabled: true,
  createdAt: ts,
  updatedAt: ts,
}

const sampleEntries: StorageEntry[] = [
  {
    name: 'deploy-helper',
    path: '/deploy-helper',
    isDir: true,
    size: 0,
    mtime: ts,
    previewKind: 'none',
    editableText: false,
  },
  {
    name: 'archive',
    path: '/archive',
    isDir: true,
    isMountPoint: true,
    mountImplId: 'impl_personal_1',
    size: 0,
    mtime: ts,
    previewKind: 'none',
    editableText: false,
  },
  {
    name: 'notes.md',
    path: '/notes.md',
    isDir: false,
    size: 128,
    mediaType: 'text/markdown',
    mtime: ts,
    etag: 'etag-v1',
    previewKind: 'markdown',
    editableText: true,
    replicaSummary: { synced: 2, target: 2, status: 'healthy' },
  },
]

const sampleDrivers: StorageDriverDescriptor[] = [
  {
    id: 'google_drive',
    name: 'Google Drive',
    category: 'cloud_drive',
    description: 'Google Drive 30TB',
    capabilities: { nativeDir: true, rangeRead: true, streamingWrite: true, directRedirect: false, quotaReport: true, oauthProvider: 'google_drive' },
    fields: [
      { key: 'clientId', label: 'Client ID', type: 'text', required: true },
      { key: 'clientSecret', label: 'Client Secret', type: 'password', secret: true, required: true },
      { key: 'refreshToken', label: 'Refresh Token', type: 'password', secret: true },
      { key: 'rcloneTokenJson', label: 'rclone Token JSON', type: 'password', secret: true },
      { key: 'rootFolderPath', label: '隔离目录', type: 'text', defaultValue: '/AIBuilder-Storage' },
    ],
  },
]

function makeApi(isSiteAdmin = true) {
  const api = new PlatformApi('https://controller.example')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({
    id: 'user_1',
    name: 'Admin',
    email: 'admin@example.test',
    isSiteAdmin,
  })
  vi.spyOn(api, 'memoryScopes').mockResolvedValue({ scopes: memScopes, limits: memLimits })
  vi.spyOn(api, 'memoryItems').mockResolvedValue({ items: [], total: 0, hasMore: false })
  vi.spyOn(api, 'tables').mockResolvedValue({ tables: [] })
  const overview: StorageOverview = {
    isSiteAdmin,
    volumes: isSiteAdmin ? [homeVolume, personalVolume, projectVolume, globalRootVolume] : [homeVolume, personalVolume, projectVolume],
    devices: isSiteAdmin ? [gdriveDevice, globalLocalDevice] : [gdriveDevice],
    policies: [personalPolicy],
    implementations: isSiteAdmin ? [personalImpl, globalImpl] : [personalImpl],
    mirrors: [sampleMirror],
    webdavRootUrl: '/dav/',
  }
  vi.spyOn(api, 'storageOverview').mockResolvedValue(overview)
  vi.spyOn(api, 'storageDrivers').mockResolvedValue(sampleDrivers)
  vi.spyOn(api, 'storageEntries').mockResolvedValue({
    volume: homeVolume,
    path: '/',
    entries: sampleEntries,
  })
  return api
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value() { this.setAttribute('open', '') },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value() { this.removeAttribute('open') },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Unified Cloud Drive & Layered Storage Workbench UI', () => {
  it('shows the image controls only in the opened drive preview and keeps its preview URL and download action', async () => {
    const api = makeApi()
    const image: StorageEntry = { name: 'chart.png', path: '/chart.png', size: 125, mtime: ts, isDir: false, mediaType: 'image/png', previewKind: 'image', editableText: false }
    vi.mocked(api.storageEntries).mockResolvedValue({ volume: homeVolume, path: '/', entries: [image] })
    render(<MemoryWorkspace api={api} active enableUnifiedDrive machines={[nodeMachine]} projects={projectsFixture} currentUserId="user_1" />)
    fireEvent.click(await screen.findByRole('button', { name: '平台个人空间' }))
    const entry = await screen.findByRole('button', { name: image.name })
    expect(screen.queryByRole('group', { name: '图片工具' })).toBeNull()
    fireEvent.click(entry)
    const preview = within(await screen.findByRole('complementary', { name: '预览 chart.png' }))
    expect(preview.getByRole('img', { name: image.name }).getAttribute('src')).toBe(storageContentUrl(api.origin, homeVolume.id, image.path, true))
    expect(preview.getByRole('group', { name: '图片工具' })).toBeTruthy()
    expect(preview.getByRole('button', { name: '下载 chart.png' })).toBeTruthy()
  })

  it('renders parallel multi-drive items under 文件, hides 全局根空间 for non-admin, and supports inline text editing & skill registration', async () => {
    const api = makeApi(true)
    const writeText = vi.spyOn(api, 'storageWriteText').mockResolvedValue({
      ...sampleEntries[2],
      etag: 'etag-v2',
    })
    vi.spyOn(api, 'storageReadText').mockResolvedValue({
      path: '/notes.md',
      content: '# 初始文档',
      etag: 'etag-v1',
      size: 128,
      mtime: ts,
      mediaType: 'text/markdown',
    })
    const registerSkill = vi.spyOn(api, 'registerStorageSkill').mockResolvedValue({
      id: 'skill_1',
      ownerId: 'user_1',
      scope: 'personal',
      name: 'deploy-helper',
      slug: 'deploy-helper',
      description: '自动部署助手',
      fileCount: 1,
      files: [],
      hasScripts: false,
      size: 64,
      skillBundle: true,
      canEdit: true,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    } as CloudSkillDetail)
    const onCloudSkillsChanged = vi.fn()

    render(
      <MemoryWorkspace
        api={api}
        active
        enableUnifiedDrive
        machines={[nodeMachine]}
        projects={projectsFixture}
        currentUserId="user_1"
        onCloudSkillsChanged={onCloudSkillsChanged}
      />,
    )

    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    await waitFor(() => expect(rail.getByRole('button', { name: '平台个人空间' })).toBeTruthy())
    expect(rail.getByRole('button', { name: '30TB 私人媒体库' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '项目空间 · Alpha 协作' })).toBeTruthy()
    expect(rail.getByRole('button', { name: /全局根空间/ })).toBeTruthy()
    expect(rail.queryByRole('button', { name: '存储与镜像管理' })).toBeNull()

    // Open 平台个人空间 explorer
    fireEvent.click(rail.getByRole('button', { name: '平台个人空间' }))
    await screen.findByText('notes.md')
    expect(screen.getByText('挂载点')).toBeTruthy()
    expect(screen.getByText('2/2')).toBeTruthy()

    // Click notes.md -> opens inline editor -> edit & save with expectedEtag
    fireEvent.click(screen.getByRole('button', { name: 'notes.md' }))
    const editor = await screen.findByLabelText('编辑文件 notes.md')
    fireEvent.change(editor, { target: { value: '# 已更新文档' } })
    fireEvent.click(screen.getByRole('button', { name: '保存更改' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('vol_home_user_1', {
        path: '/notes.md',
        content: '# 已更新文档',
        expectedEtag: 'etag-v1',
      }),
    )

    // Open WebDAV mount popover
    fireEvent.click(screen.getByRole('button', { name: /挂载与访问/ }))
    expect(screen.getByText('https://controller.example/dav/home/')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '完成' }))

    // Register folder deploy-helper as Cloud $skill
    fireEvent.click(screen.getByRole('button', { name: 'deploy-helper 更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '注册为云端 $skill' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认注册' }))
    await waitFor(() =>
      expect(registerSkill).toHaveBeenCalledWith('vol_home_user_1', expect.objectContaining({
        path: '/deploy-helper',
        slug: 'deploy-helper',
        createSkillMdIfMissing: true,
      })),
    )
    expect(onCloudSkillsChanged).toHaveBeenCalledOnce()
  }, 20000)

  it('opens management from 文件, preserves global-root browsing, and keeps collapse and search navigation working', async () => {
    const api = makeApi(true)
    render(<MemoryWorkspace api={api} active enableUnifiedDrive projects={projectsFixture} currentUserId="user_1" />)
    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    await rail.findByRole('button', { name: '平台个人空间' })
    expect(rail.queryByRole('button', { name: '存储与镜像管理' })).toBeNull()

    fireEvent.click(rail.getByRole('button', { name: '文件' }))
    await screen.findByText('我的 Google 30TB 网盘')
    expect(rail.getByRole('button', { name: '文件' }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(rail.getByRole('button', { name: '收起 文件' }))
    expect(rail.queryByRole('button', { name: /全局根空间/ })).toBeNull()
    expect(screen.getByText('我的 Google 30TB 网盘')).toBeTruthy()
    fireEvent.click(rail.getByRole('button', { name: '展开 文件' }))
    fireEvent.click(rail.getByRole('button', { name: /全局根空间/ }))
    await waitFor(() => expect(api.storageEntries).toHaveBeenCalledWith('vol_global_root', '/', expect.any(AbortSignal)))
    expect(rail.getByRole('button', { name: '文件' }).getAttribute('aria-current')).toBeNull()

    fireEvent.click(rail.getByRole('button', { name: '文件' }))
    await screen.findByText('我的 Google 30TB 网盘')
    fireEvent.click(rail.getByRole('button', { name: '平台个人空间' }))
    await screen.findByText('notes.md')
    fireEvent.click(rail.getByRole('button', { name: '收起信息导航' }))
    fireEvent.click(rail.getByRole('button', { name: '文件' }))
    await screen.findByText('我的 Google 30TB 网盘')
    fireEvent.click(rail.getByRole('button', { name: '展开信息导航' }))
    fireEvent.change(rail.getByRole('textbox', { name: '搜索信息导航' }), { target: { value: '镜像' } })
    fireEvent.click(rail.getByRole('button', { name: '文件' }))
    expect(screen.getByText('我的 Google 30TB 网盘')).toBeTruthy()
  })

  it('keeps 文件 management accessible before any storage volumes exist', async () => {
    const api = makeApi(false)
    vi.mocked(api.storageOverview).mockResolvedValue({ isSiteAdmin: false, volumes: [], devices: [], policies: [], implementations: [], mirrors: [], webdavRootUrl: '/dav/' })
    render(<MemoryWorkspace api={api} active enableUnifiedDrive projects={[]} currentUserId="user_1" />)
    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    fireEvent.click(rail.getByRole('button', { name: '文件' }))
    expect(await screen.findByRole('button', { name: /添加存储设备/ })).toBeTruthy()
    expect(rail.queryByRole('button', { name: '存储与镜像管理' })).toBeNull()
  })

  it('hides 全局根空间 and Site Admin switch for non-admin users', async () => {
    const api = makeApi(false)
    render(
      <MemoryWorkspace
        api={api}
        active
        enableUnifiedDrive
        machines={[nodeMachine]}
        projects={projectsFixture}
        currentUserId="user_1"
      />,
    )
    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    await waitFor(() => expect(rail.getByRole('button', { name: '平台个人空间' })).toBeTruthy())
    expect(rail.queryByRole('button', { name: /全局根空间/ })).toBeNull()
    fireEvent.click(rail.getByRole('button', { name: '文件' }))
    await screen.findByText('我的 Google 30TB 网盘')
    expect(screen.queryByRole('button', { name: /全局存储管理/ })).toBeNull()
  }, 20000)

  it('renders layered StorageManagementView with human-friendly labels, Site Admin scope toggle, 30TB quota bar, and live test/sync actions', async () => {
    const api = makeApi(true)
    const testDevice = vi.spyOn(api, 'testStorageDevice').mockResolvedValue(gdriveDevice)
    const syncPolicy = vi.spyOn(api, 'syncStoragePolicy').mockResolvedValue(undefined)

    render(
      <MemoryWorkspace
        api={api}
        active
        enableUnifiedDrive
        machines={[nodeMachine]}
        projects={projectsFixture}
        currentUserId="user_1"
      />,
    )

    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    await waitFor(() => expect(rail.getByRole('button', { name: '文件' })).toBeTruthy())
    fireEvent.click(rail.getByRole('button', { name: '文件' }))

    await screen.findByText('我的 Google 30TB 网盘')
    expect(screen.getByText(/30\.0 TB/)).toBeTruthy()
    // Must not leak raw internal device IDs as visible text
    expect(screen.queryByText('dev_gdrive_30tb')).toBeNull()

    // Test connection on personal Google Drive
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(testDevice).toHaveBeenCalledWith('dev_gdrive_30tb'))

    // Switch to Site Admin Global Scope
    fireEvent.click(screen.getByRole('button', { name: /全局存储管理/ }))
    expect(screen.getByText('默认平台本地存储')).toBeTruthy()

    // Switch back to Personal scope and test Policy sync
    fireEvent.click(screen.getByRole('button', { name: /我的私人存储/ }))
    fireEvent.click(screen.getByRole('tab', { name: /存储与备份策略/ }))
    expect(screen.getByText('高速盘 + 30TB 云冷备')).toBeTruthy()
    expect(screen.queryByText('pol_personal_1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /立即巡检同步/ }))
    await waitFor(() => expect(syncPolicy).toHaveBeenCalledWith('pol_personal_1'))

    // Switch to Mirrors tab
    fireEvent.click(screen.getByRole('tab', { name: /镜像下载站/ }))
    expect(screen.getByText('工具发布镜像站')).toBeTruthy()
    expect(screen.getByText('公开免登录')).toBeTruthy()
  }, 20000)

  it('displays Node storage disk bar and sandbox whitelist directories in MachineView', () => {
    render(
      <MachineView
        machine={nodeMachine}
        resource={{ kind: 'machine', machineId: nodeMachine.id, section: 'details' }}
        projects={[]}
        projectDetails={{}}
        sessions={[]}
        currentUserId="user_1"
        onLoadProject={vi.fn()}
        onInspect={vi.fn()}
        onStartChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenSession={vi.fn()}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onSettings={vi.fn()}
      />,
    )

    const region = screen.getByRole('region', { name: '节点存储与沙箱目录' })
    expect(within(region).getByText('存储通道已连接')).toBeTruthy()
    expect(within(region).getByText('数据白名单根目录')).toBeTruthy()
    expect(within(region).getByText('D:\\node-data')).toBeTruthy()
    expect(within(region).getByText('存储空间目录')).toBeTruthy()
    expect(within(region).getByText('D:\\node-data\\storage')).toBeTruthy()
    expect(within(region).getByText('工作区目录')).toBeTruthy()
    expect(within(region).getByText('D:\\node-data\\workspaces')).toBeTruthy()
    expect(within(region).getByText(/2\.0 TB/)).toBeTruthy()
  })
})
