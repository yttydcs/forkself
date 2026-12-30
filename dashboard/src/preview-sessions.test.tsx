import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { parsePreviewPlugins, PreviewPluginContractError, type PersonalPreviewPlugin } from './preview-plugin-contract'
import { PreviewSessionIcon, resolvePreviewPluginMeta } from './preview-plugin-icon'
import { looksLikePreviewUrl, normalizeUserPreviewUrl, type PreviewSession } from './preview-session-contract'
import { withReviewImages } from './review-message'
import type { Machine, Project, User } from './types'
import { WorkspaceRail } from './workspace-rail'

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

const user: User = { id: 'user_1', email: 'dev@example.test', name: 'Dev' }

const project: Project = {
  id: 'proj_1',
  name: '核心产品仓',
  ownerId: 'user_1',
  myRole: 'owner',
  createdAt: '2026-12-30T00:00:00Z',
  updatedAt: '2026-12-30T00:00:00Z',
}

const machine: Machine = {
  id: 'mach_1',
  ownerId: 'user_1',
  name: 'DEV-NODE',
  os: 'windows',
  arch: 'amd64',
  version: 'dev-42-4aaa7bb',
  instanceId: 'inst_1',
  capacity: 8,
  roots: ['D:\\workspace\\demo'],
  harnesses: [{
    id: 'codex',
    name: 'Codex',
    protocol: 'codex-app-server',
    available: true,
    capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
  }],
  lastSeen: '2026-12-30T00:00:00Z',
  online: true,
  revoked: false,
}

describe('Preview plugin icon resolution & manifest icon contract', () => {
  it('resolves built-in plugin icons for URL, image, markdown, spreadsheet, and code sessions, and honors personal plugin preset & safe SVG icons', () => {
    const customSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="9"/></svg>'
    const plugins: PersonalPreviewPlugin[] = [
      {
        id: 'org.figma.proto',
        name: '原型画布',
        version: '1.2.0',
        type: 'preview',
        entry: 'index.html',
        extensions: ['proto'],
        icon: customSvg,
        sha256: 'a'.repeat(64),
        enabled: true,
      },
      {
        id: 'org.theme.tokens',
        name: '主题色板',
        version: '1.0.0',
        type: 'preview',
        entry: 'index.html',
        extensions: ['tokens'],
        icon: 'palette',
        sha256: 'b'.repeat(64),
        enabled: true,
      },
    ]

    expect(resolvePreviewPluginMeta({ sourceKind: 'url' }, plugins).pluginId).toBe('builtin:web')
    expect(resolvePreviewPluginMeta({ sourceKind: 'asset', name: 'hero.png', mediaType: 'image/png' }, plugins).pluginId).toBe('builtin:image')
    expect(resolvePreviewPluginMeta({ sourceKind: 'workspace_file', name: 'README.md' }, plugins).pluginId).toBe('builtin:markdown')
    expect(resolvePreviewPluginMeta({ sourceKind: 'workspace_file', name: 'metrics.xlsx' }, plugins).pluginId).toBe('builtin:xlsx')
    expect(resolvePreviewPluginMeta({ sourceKind: 'workspace_file', name: 'App.tsx' }, plugins).pluginId).toBe('builtin:source')

    const svgResolved = resolvePreviewPluginMeta({ sourceKind: 'asset', name: 'flow.proto' }, plugins)
    expect(svgResolved.pluginId).toBe('personal:org.figma.proto')
    expect(svgResolved.pluginLabel).toBe('原型画布')
    expect(svgResolved.svgDataUrl).toContain('data:image/svg+xml;utf8,')
    expect(decodeURIComponent(svgResolved.svgDataUrl!)).toContain('xmlns="http://www.w3.org/2000/svg"')

    const withStandardXmlns = parsePreviewPlugins({
      plugins: [{
        id: 'org.svg.xmlns',
        name: 'SVG 标准命名空间',
        version: '1.0.0',
        type: 'preview',
        entry: 'index.html',
        extensions: ['svgx'],
        icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 12h16"/></svg>',
        sha256: 'd'.repeat(64),
        enabled: true,
      }],
    })
    expect(withStandardXmlns).toHaveLength(1)

    const presetResolved = resolvePreviewPluginMeta({ sourceKind: 'workspace_file', name: 'dark.tokens' }, plugins)
    expect(presetResolved.pluginId).toBe('personal:org.theme.tokens')
    expect(presetResolved.svgDataUrl).toBeUndefined()

    const { container } = render(
      <PreviewSessionIcon
        session={{
          sourceKind: 'asset',
          title: 'flow.proto',
          assetName: 'flow.proto',
        }}
        plugins={plugins}
      />,
    )
    const img = container.querySelector('img.preview-plugin-svg-icon')
    expect(img).not.toBeNull()
  })

  it('rejects unsafe inline SVG icons in parsePreviewPlugins', () => {
    expect(() =>
      parsePreviewPlugins({
        plugins: [{
          id: 'org.bad.icon',
          name: 'Bad',
          version: '1.0.0',
          type: 'preview',
          entry: 'index.html',
          extensions: ['bad'],
          icon: '<svg onload="alert(1)"><circle cx="1" cy="1" r="1"/></svg>',
          sha256: 'c'.repeat(64),
          enabled: true,
        }],
      }),
    ).toThrow(PreviewPluginContractError)
  })

  it('distinguishes filenames from URLs in the unified omnibox', () => {
    expect(looksLikePreviewUrl('app.tsx')).toBe(false)
    expect(looksLikePreviewUrl('index.html')).toBe(false)
    expect(looksLikePreviewUrl('banner.png')).toBe(false)
    expect(looksLikePreviewUrl('localhost:5173/dashboard')).toBe(true)
    expect(looksLikePreviewUrl('https://example.com/app')).toBe(true)
    expect(looksLikePreviewUrl('figma.com/file/123')).toBe(true)
    expect(normalizeUserPreviewUrl('localhost:5173/dashboard')).toBe('http://localhost:5173/dashboard')
    expect(normalizeUserPreviewUrl('figma.com/file/123')).toBe('https://figma.com/file/123')
  })
})

describe('WorkspaceRail Project & Machine + launcher and direct drag-and-drop creation', () => {
  it('opens the Codex-style launcher from Project + menu and creates URL & workspace-file Preview Sessions', async () => {
    const api = new PlatformApi('https://controller.example.test')
    vi.spyOn(api, 'project').mockResolvedValue({
      project,
      members: [],
      locations: [{
        id: 'loc_1',
        projectId: project.id,
        machineId: machine.id,
        cwd: 'D:\\workspace\\demo',
        createdAt: '2026-12-30T00:00:00Z',
      }],
    })
    vi.spyOn(api, 'listWorkspaces').mockResolvedValue([])
    vi.spyOn(api, 'workspaceFiles').mockResolvedValue({
      cwd: 'D:\\workspace\\demo',
      files: [{ path: 'public/banner.png', isDir: false }],
    })

    const onOpen = vi.fn()
    const createdUrlSession: PreviewSession = {
      id: 'psess_11111111111111111111111111111111',
      scope: 'project',
      ownerId: user.id,
      projectId: project.id,
      sourceKind: 'url',
      title: 'localhost:5173/app',
      url: 'http://localhost:5173/app',
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    }
    const createdFileSession: PreviewSession = {
      id: 'psess_22222222222222222222222222222222',
      scope: 'project',
      ownerId: user.id,
      projectId: project.id,
      machineId: machine.id,
      sourceKind: 'workspace_file',
      title: 'banner.png',
      workspaceCwd: 'D:\\workspace\\demo',
      workspacePath: 'public/banner.png',
      pluginId: 'builtin:image',
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    }
    const onCreatePreviewSession = vi.fn()
      .mockResolvedValueOnce(createdUrlSession)
      .mockResolvedValueOnce(createdFileSession)

    const view = render(
      <WorkspaceRail
        api={api}
        user={user}
        machines={[machine]}
        sessions={[]}
        previewSessions={[]}
        projects={[project]}
        selected={undefined}
        onOpen={onOpen}
        onCreatePreviewSession={onCreatePreviewSession}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
      />,
    )

    // 1. Click Project + button -> choose 添加 Preview Session… -> create URL Session via omnibox
    fireEvent.click(screen.getByRole('button', { name: `在 ${project.name} 新建或引用` }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '添加 Preview Session…' }))
    const omnibox = await screen.findByLabelText('搜索文件或输入 URL')
    expect(screen.getByText('网页 URL')).toBeTruthy()
    expect(screen.getByText('工作区文件')).toBeTruthy()
    expect(screen.getByText('上传本地图片 / 文件')).toBeTruthy()
    expect(screen.getByText('新建 Agent 对话')).toBeTruthy()

    fireEvent.change(omnibox, { target: { value: 'localhost:5173/app' } })
    fireEvent.submit(omnibox.closest('form')!)

    await waitFor(() => expect(onCreatePreviewSession).toHaveBeenCalledWith({
      scope: 'project',
      projectId: project.id,
      sourceKind: 'url',
      url: 'http://localhost:5173/app',
      title: 'localhost:5173/app',
    }))
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'preview-session', previewSessionId: createdUrlSession.id }),
      undefined,
    )

    // 2. Re-open launcher and pick a live workspace file from omnibox search
    fireEvent.click(screen.getByRole('button', { name: `在 ${project.name} 新建或引用` }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '添加 Preview Session…' }))
    const omnibox2 = await screen.findByLabelText('搜索文件或输入 URL')
    // Pressing Enter immediately on a non-URL filename before debounced search resolves must NOT create a bogus URL session
    fireEvent.change(omnibox2, { target: { value: 'banner.png' } })
    fireEvent.submit(omnibox2.closest('form')!)
    expect(onCreatePreviewSession).toHaveBeenCalledTimes(1)

    const fileMatch = await screen.findByText('banner.png')
    fireEvent.click(fileMatch.closest('button')!)

    await waitFor(() => expect(onCreatePreviewSession).toHaveBeenLastCalledWith({
      scope: 'project',
      projectId: project.id,
      machineId: machine.id,
      sourceKind: 'workspace_file',
      workspaceCwd: 'D:\\workspace\\demo',
      workspacePath: 'public/banner.png',
      title: 'banner.png',
    }))

    // 3. Rendered Preview Sessions appear under the Project in the left sidebar
    view.rerender(
      <WorkspaceRail
        api={api}
        user={user}
        machines={[machine]}
        sessions={[]}
        previewSessions={[createdUrlSession, createdFileSession]}
        projects={[project]}
        selected={{ kind: 'preview-session', previewSessionId: createdFileSession.id, pageId: '0'.repeat(32) }}
        onOpen={onOpen}
        onCreatePreviewSession={onCreatePreviewSession}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
      />,
    )
    expect(screen.getByText('localhost:5173/app')).toBeTruthy()
    expect(screen.getByText('banner.png')).toBeTruthy()

    // 4. Viewer role cannot trigger workspace-file sync from the sidebar context menu
    view.rerender(
      <WorkspaceRail
        api={api}
        user={user}
        machines={[machine]}
        sessions={[]}
        previewSessions={[createdFileSession]}
        projects={[{ ...project, myRole: 'viewer' }]}
        selected={{ kind: 'preview-session', previewSessionId: createdFileSession.id, pageId: '0'.repeat(32) }}
        onOpen={onOpen}
        onCreatePreviewSession={onCreatePreviewSession}
        onSyncPreviewSession={vi.fn()}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
      />,
    )
    fireEvent.contextMenu(screen.getByText('banner.png'))
    expect(screen.queryByRole('menuitem', { name: '从设备同步最新文件' })).toBeNull()
  })

  it('treats go.mod and workspace filenames as workspace files rather than URLs and promotes personal workspace files to machine scope', async () => {
    const api = new PlatformApi('https://controller.example.test')
    expect(looksLikePreviewUrl('go.mod')).toBe(false)
    expect(looksLikePreviewUrl('go.sum')).toBe(false)
    expect(looksLikePreviewUrl('schema.prisma')).toBe(false)

    vi.spyOn(api, 'workspaceFiles').mockResolvedValue({
      cwd: 'D:\\workspace\\demo',
      files: [{ path: 'go.mod', isDir: false }],
    })
    const createdGoMod: PreviewSession = {
      id: 'psess_55555555555555555555555555555555',
      scope: 'machine',
      ownerId: user.id,
      machineId: machine.id,
      sourceKind: 'workspace_file',
      title: 'go.mod',
      workspaceCwd: 'D:\\workspace\\demo',
      workspacePath: 'go.mod',
      assetId: 'asset_gomod_1',
      assetName: 'go.mod',
      assetMediaType: 'text/plain',
      assetSize: 256,
      assetPreviewable: true,
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    }
    const existingPersonalUrl: PreviewSession = {
      id: 'psess_66666666666666666666666666666666',
      scope: 'personal',
      ownerId: user.id,
      sourceKind: 'url',
      title: '个人看板',
      url: 'https://board.example.test',
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    }
    const onCreatePreviewSession = vi.fn().mockResolvedValue(createdGoMod)

    render(
      <WorkspaceRail
        api={api}
        user={user}
        machines={[machine]}
        sessions={[]}
        previewSessions={[existingPersonalUrl]}
        projects={[project]}
        selected={undefined}
        onOpen={vi.fn()}
        onCreatePreviewSession={onCreatePreviewSession}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '添加个人 Preview Session' }))
    fireEvent.click(await screen.findByText('工作区文件'))
    const omnibox = await screen.findByLabelText('搜索文件或输入 URL')
    fireEvent.change(omnibox, { target: { value: 'go.mod' } })
    await screen.findAllByText('go.mod')
    fireEvent.submit(omnibox.closest('form')!)

    await waitFor(() => expect(onCreatePreviewSession).toHaveBeenCalledWith({
      scope: 'machine',
      machineId: machine.id,
      sourceKind: 'workspace_file',
      workspaceCwd: 'D:\\workspace\\demo',
      workspacePath: 'go.mod',
      title: 'go.mod',
    }))
  })

  it('creates Preview Sessions by direct drag-and-drop of files onto Project rows and URLs onto Machine rows', async () => {
    const api = new PlatformApi('https://controller.example.test')
    vi.spyOn(api, 'uploadAsset').mockResolvedValue({
      id: 'asset_hero_1',
      name: 'hero.png',
      mediaType: 'image/png',
      size: 4,
      previewable: true,
      projectId: project.id,
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
      version: 1,
    })

    const imgPreview: PreviewSession = {
      id: 'psess_33333333333333333333333333333333',
      scope: 'project',
      ownerId: user.id,
      projectId: project.id,
      sourceKind: 'asset',
      title: 'hero.png',
      assetId: 'asset_hero_1',
      assetName: 'hero.png',
      assetMediaType: 'image/png',
      assetSize: 4,
      assetPreviewable: true,
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    }
    const machineUrlPreview: PreviewSession = {
      id: 'psess_44444444444444444444444444444444',
      scope: 'machine',
      ownerId: user.id,
      machineId: machine.id,
      sourceKind: 'url',
      title: '127.0.0.1:8080/metrics',
      url: 'http://127.0.0.1:8080/metrics',
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    }
    const onCreatePreviewSession = vi.fn()
      .mockResolvedValueOnce(imgPreview)
      .mockResolvedValueOnce(machineUrlPreview)
    const onOpen = vi.fn()

    render(
      <WorkspaceRail
        api={api}
        user={user}
        machines={[machine]}
        sessions={[]}
        previewSessions={[]}
        projects={[project]}
        selected={undefined}
        onOpen={onOpen}
        onCreatePreviewSession={onCreatePreviewSession}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
      />,
    )

    // 1. Drop an image file directly onto the Project row
    const projectRow = screen.getByText(project.name).closest('[data-nav-tree-row]')!
    const droppedFile = new File([new Uint8Array([137, 80, 78, 71])], 'hero.png', { type: 'image/png' })
    fireEvent.drop(projectRow, {
      dataTransfer: {
        types: ['Files'],
        files: [droppedFile],
        getData: () => '',
      },
    })

    await waitFor(() => expect(onCreatePreviewSession).toHaveBeenCalledWith({
      scope: 'project',
      projectId: project.id,
      sourceKind: 'asset',
      assetId: 'asset_hero_1',
      title: 'hero.png',
    }))
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'preview-session', previewSessionId: imgPreview.id }),
      undefined,
    )

    // 2. Drop a URL directly onto the Machine row (enable machine filter first)
    fireEvent.click(screen.getByRole('button', { name: '展示机器' }))
    const machineRow = screen.getByText(machine.name).closest('[data-nav-tree-row]')!
    fireEvent.drop(machineRow, {
      dataTransfer: {
        types: ['text/uri-list'],
        files: [],
        getData: (type: string) => (type === 'text/uri-list' ? 'http://127.0.0.1:8080/metrics' : ''),
      },
    })

    await waitFor(() => expect(onCreatePreviewSession).toHaveBeenCalledWith({
      scope: 'machine',
      machineId: machine.id,
      sourceKind: 'url',
      url: 'http://127.0.0.1:8080/metrics',
      title: '127.0.0.1:8080/metrics',
    }))
  })
})

describe('withReviewImages non-image Preview Session original file delivery', () => {
  it('attaches unshared non-image Preview Session files when includeOriginal is true', async () => {
    const api = new PlatformApi('https://controller.example.test')
    const mdFile = {
      assetId: 'asset_md_1',
      name: 'PRD.md',
      mediaType: 'text/markdown',
      size: 512,
      previewable: true,
    }
    const result = await withReviewImages(api, 'session_1', 'proj_1', { text: '请按标注修改文档' }, [
      {
        file: mdFile,
        includeOriginal: true,
        number: 1,
        note: {
          id: 'note_md_1',
          text: '补充验收标准',
          author: 'Dev',
          createdAt: '2026-12-30T00:00:00Z',
          resolved: false,
        },
      },
    ])
    expect(result.attachments).toEqual([mdFile])
  })
})
