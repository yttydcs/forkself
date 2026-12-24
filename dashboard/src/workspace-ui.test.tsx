import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { Conversation } from './conversation'
import { NewConversationPage } from './new-conversation'
import type { Machine, Project, ProjectDetail, Session, Workspace, WorkspaceDiffResponse } from './types'
import { WorkspaceDetailModal } from './workspace-detail-modal'
import { CreateMainWorkspaceModal, DeriveBranchWorkspaceModal } from './workspace-modals'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: false }

const nodeMachine: Machine = {
  id: 'machine_node_1',
  ownerId: 'user_1',
  kind: 'node',
  name: '研发工作站',
  os: 'linux',
  arch: 'amd64',
  version: '1.0.0',
  instanceId: 'inst_node_1',
  capacity: 4,
  roots: ['/srv/projects', '/srv/sandbox'],
  harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
  lastSeen: '2026-12-08T00:00:00Z',
  online: true,
  revoked: false,
}

const clusterMachine: Machine = {
  ...nodeMachine,
  id: 'machine_cluster_1',
  kind: 'kubernetes_cluster',
  name: 'k3s-dev-cluster',
  roots: ['/workspace'],
  clusterConfig: {
    deviceResourceId: 'dev_k3s',
    namespace: 'agents',
    image: 'registry.example.test/worker:latest',
    imagePullPolicy: 'IfNotPresent',
    controllerUrl: 'https://controller.example.test',
    minReplicas: 0,
    maxReplicas: 4,
    idleTtlSeconds: 600,
    workspaceStorage: 'pvc',
    workspaceStorageAccessMode: 'rwo',
    storageSizeGiB: 40,
  },
  clusterStatus: {
    desiredReplicas: 1,
    readyReplicas: 1,
    busyReplicas: 0,
    provisioningReplicas: 0,
    relayConnected: true,
    workers: [],
  },
}

const project: Project = {
  id: 'proj_demo',
  name: 'Demo 平台',
  ownerId: 'user_1',
  myRole: 'owner',
  repoManifest: {
    primaryRemoteUrl: 'https://git.example.test/org/demo.git',
    defaultBranch: 'main',
  },
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-08T00:00:00Z',
}

const projectDetails: Record<string, ProjectDetail> = {
  proj_demo: {
    project,
    members: [],
    locations: [
      {
        id: 'loc_1',
        projectId: 'proj_demo',
        machineId: nodeMachine.id,
        cwd: '/srv/projects/demo',
        name: 'demo-main',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ],
  },
}

const mainWorkspace: Workspace = {
  id: 'ws_main_1',
  projectId: 'proj_demo',
  isDefault: true,
  machineId: nodeMachine.id,
  machineName: nodeMachine.name,
  name: 'demo-main',
  kind: 'main',
  path: '/srv/projects/demo',
  hasGit: true,
  status: 'ready',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-08T00:00:00Z',
}

const branchWorkspace: Workspace = {
  id: 'ws_branch_1',
  projectId: 'proj_demo',
  machineId: nodeMachine.id,
  machineName: nodeMachine.name,
  name: 'feat-workspace',
  kind: 'branch',
  path: '/srv/projects/.aib-workspaces/ws_branch_1',
  parentWorkspaceId: mainWorkspace.id,
  parentWorkspaceName: 'demo-main',
  originPath: '/srv/projects/demo',
  baseRef: 'main',
  branchName: 'ws/feat-workspace',
  hasGit: true,
  status: 'ready',
  activeSessions: [
    { sessionId: 'sess_current', title: '主控开发会话', status: 'idle', harnessId: 'codex' },
    { sessionId: 'sess_collab', title: '前端联调子会话', status: 'running', harnessId: 'codex' },
  ],
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-08T01:00:00Z',
}

const branchSession: Session = {
  id: 'sess_current',
  ownerId: 'user_1',
  projectId: 'proj_demo',
  machineId: nodeMachine.id,
  harnessId: 'codex',
  cwd: branchWorkspace.path,
  title: '主控开发会话',
  status: 'idle',
  capabilities,
  workspaceId: branchWorkspace.id,
  workspaceName: branchWorkspace.name,
  workspaceKind: 'branch',
  workspaceOriginPath: branchWorkspace.originPath,
  workspaceBranch: branchWorkspace.branchName,
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-08T01:00:00Z',
}

const branchDiff: WorkspaceDiffResponse = {
  workspaceId: branchWorkspace.id,
  path: branchWorkspace.path,
  originPath: branchWorkspace.originPath,
  hasGit: true,
  clean: false,
  repos: [],
  nonGitChanges: [
    { relPath: 'docs/plan.md', status: 'modified' },
  ],
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '')
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open')
    },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('WorkspacePicker and create/derive modals', () => {
  it('opens DeriveBranchWorkspaceModal from WorkspacePicker footer, submits payload, and selects new branch workspace without numeric count badges', async () => {
    const derivedWs: Workspace = {
      ...branchWorkspace,
      id: 'ws_branch_new',
      name: 'feat-modal-test',
      branchName: 'ws/custom-modal',
      path: '/srv/projects/.aib-workspaces/ws_branch_new',
    }
    const onCreateWorkspace = vi.fn().mockResolvedValue(derivedWs)
    const onStart = vi.fn().mockResolvedValue(true)

    render(
      <NewConversationPage
        machines={[nodeMachine]}
        sessions={[]}
        projects={[project]}
        workspaces={[mainWorkspace, branchWorkspace]}
        projectDetails={projectDetails}
        currentUserId="user_1"
        draft="开始新分支任务"
        onDraftChange={vi.fn()}
        initialProjectId={project.id}
        onLoadProject={vi.fn()}
        onCreateWorkspace={onCreateWorkspace}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    const trigger = screen.getByRole('button', { name: '工作区 demo-main' })
    fireEvent.click(trigger)

    // Verify grouped options with no decorative count badges and no synthetic "原生默认" row
    const listbox = screen.getByRole('listbox', { name: '工作区' })
    expect(listbox.textContent).not.toContain('原生默认')
    expect(listbox.textContent).not.toContain('个仓')
    expect(listbox.textContent).not.toContain('个会话')
    expect(screen.getByRole('button', { name: /\+ 绑定主工作区目录…/ })).toBeTruthy()

    // Click "+ 派生分支工作区…" to open independent modal
    fireEvent.click(screen.getByRole('button', { name: /\+ 派生分支工作区…/ }))
    const dialog = await screen.findByRole('dialog', { name: '派生分支工作区' })
    expect(within(dialog).getByText(/若源目录包含 Git 仓库（含多子仓）将自动创建原生 worktree/)).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText(/工作区名称/), { target: { value: 'feat-modal-test' } })
    fireEvent.change(within(dialog).getByLabelText(/自定义分支名/), { target: { value: 'ws/custom-modal' } })
    fireEvent.click(within(dialog).getByLabelText(/带入未提交改动/))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建分支工作区' }))

    await waitFor(() =>
      expect(onCreateWorkspace).toHaveBeenCalledWith({
        projectId: 'proj_demo',
        machineId: nodeMachine.id,
        kind: 'branch',
        parentWorkspaceId: mainWorkspace.id,
        name: 'feat-modal-test',
        branchName: 'ws/custom-modal',
        includeUncommitted: true,
      }),
    )
  })

  it('supports CreateMainWorkspaceModal for both normal Node (allowed path validation) and K3s cluster (auto path + bootstrapFromManifest)', async () => {
    const nodeSubmit = vi.fn().mockResolvedValue(mainWorkspace)
    const nodeCreated = vi.fn()
    const nodeView = render(
      <CreateMainWorkspaceModal
        machine={nodeMachine}
        project={project}
        onSubmit={nodeSubmit}
        onCreated={nodeCreated}
        close={vi.fn()}
      />,
    )

    const nodeDialog = screen.getByRole('dialog', { name: '绑定主工作区目录' })
    fireEvent.change(within(nodeDialog).getByLabelText(/本地工作目录路径/), { target: { value: '/etc/forbidden' } })
    expect(within(nodeDialog).getByText(/路径必须位于该机器允许的根目录范围内/)).toBeTruthy()
    expect((within(nodeDialog).getByRole('button', { name: '绑定主工作区' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(within(nodeDialog).getByRole('button', { name: 'sandbox' }))
    fireEvent.change(within(nodeDialog).getByLabelText(/工作区名称/), { target: { value: '沙箱主工作区' } })
    fireEvent.click(within(nodeDialog).getByRole('button', { name: '绑定主工作区' }))

    await waitFor(() =>
      expect(nodeSubmit).toHaveBeenCalledWith({
        projectId: project.id,
        machineId: nodeMachine.id,
        kind: 'main',
        name: '沙箱主工作区',
        path: '/srv/sandbox',
      }),
    )
    expect(nodeCreated).toHaveBeenCalledWith(mainWorkspace)
    nodeView.unmount()

    // K3s cluster auto persistent path + bootstrapFromManifest
    const clusterWs: Workspace = { ...mainWorkspace, id: 'ws_cluster_main', machineId: clusterMachine.id, path: '/workspace/projects/proj_demo/main' }
    const clusterSubmit = vi.fn().mockResolvedValue(clusterWs)
    const clusterCreated = vi.fn()
    render(
      <CreateMainWorkspaceModal
        machine={clusterMachine}
        project={project}
        onSubmit={clusterSubmit}
        onCreated={clusterCreated}
        close={vi.fn()}
      />,
    )

    const clusterDialog = screen.getByRole('dialog', { name: '初始化主工作区' })
    expect(within(clusterDialog).getByText('系统会在共享持久卷上分配目录，创建后可查看实际路径。')).toBeTruthy()
    const manifestCheckbox = within(clusterDialog).getByLabelText(/按项目仓库清单初始化/) as HTMLInputElement
    expect(manifestCheckbox.checked).toBe(true)

    fireEvent.click(within(clusterDialog).getByRole('button', { name: '初始化主工作区' }))
    await waitFor(() =>
      expect(clusterSubmit).toHaveBeenCalledWith({
        projectId: project.id,
        machineId: clusterMachine.id,
        kind: 'main',
        name: 'Demo 平台 主工作区',
        bootstrapFromManifest: true,
      }),
    )
    expect(clusterCreated).toHaveBeenCalledWith(clusterWs)
  })

  it('defaults DeriveBranchWorkspaceModal source workspace to main workspace when available', () => {
    render(
      <DeriveBranchWorkspaceModal
        sourceWorkspaces={[branchWorkspace, mainWorkspace]}
        projectId={project.id}
        projectName={project.name}
        machine={nodeMachine}
        onSubmit={vi.fn()}
        onCreated={vi.fn()}
        close={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: '派生分支工作区' })
    expect(within(dialog).getByRole('button', { name: /^源工作区/ }).textContent).toContain('demo-main')
  })
})

describe('Conversation workspace header and WorkspaceDetailModal', () => {
  it('lists collaborative sessions without requesting a diff, checks non-Git files on merge and handles conflicts', async () => {
    const onLoadWorkspace = vi.fn().mockResolvedValue(branchWorkspace)
    const onLoadWorkspaceDiff = vi.fn().mockResolvedValue(branchDiff)
    const onMergeBackWorkspace = vi.fn().mockRejectedValue(
      new ApiError('合并遇到冲突，已自动中止并保持源工作区干净。', 409, 'MERGE_CONFLICT', {
        relPath: 'repo/controller', files: ['handler.go'],
      }),
    )
    const onDeleteWorkspace = vi.fn()
      .mockRejectedValueOnce(new ApiError('当前仍有活跃会话使用该工作区。', 409, 'WORKSPACE_IN_USE', {
        activeSessionCount: 1,
        activeSessions: [{ sessionId: 'sess_server', title: '服务端新会话', status: 'idle', harnessId: 'codex' }],
      }))
      .mockResolvedValueOnce(undefined)
    const onOpenSession = vi.fn()
    const onOpenNewSessionInWorkspace = vi.fn()
    const onSendMessage = vi.fn().mockResolvedValue({ commandId: 'cmd_1' })

    render(
      <Conversation
        session={branchSession}
        machine={nodeMachine}
        sessions={[branchSession]}
        machines={[nodeMachine]}
        workspace={branchWorkspace}
        projectName={project.name}
        events={[]}
        eventError={null}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        onSendMessage={onSendMessage}
        onMachine={vi.fn()}
        onOpenSession={onOpenSession}
        onLoadWorkspace={onLoadWorkspace}
        onLoadWorkspaceDiff={onLoadWorkspaceDiff}
        onMergeBackWorkspace={onMergeBackWorkspace}
        onDeleteWorkspace={onDeleteWorkspace}
        onDeriveWorkspace={vi.fn().mockResolvedValue(branchWorkspace)}
        onOpenNewSessionInWorkspace={onOpenNewSessionInWorkspace}
      />,
    )

    const wsBtn = screen.getByRole('button', { name: '工作区 feat-workspace' })
    expect(wsBtn.textContent).toBe('')
    fireEvent.focus(wsBtn)
    expect((await screen.findByRole('tooltip')).textContent).toContain('ws/feat-workspace')
    fireEvent.blur(wsBtn)
    fireEvent.click(wsBtn)

    const dialog = await screen.findByRole('dialog', { name: '工作区 · feat-workspace' })
    // 2-col lineage overview
    expect(within(dialog).getByText('分支工作区')).toBeTruthy()
    expect(within(dialog).getByText('/srv/projects/.aib-workspaces/ws_branch_1')).toBeTruthy()
    expect(within(dialog).getByText(/demo-main \(main\) · \/srv\/projects\/demo/)).toBeTruthy()

    // Collaborative sessions & jump
    await within(dialog).findByText('前端联调子会话')
    expect(within(dialog).getByText('当前会话')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '在此工作区新开会话' })).toBeTruthy()

    expect(onLoadWorkspaceDiff).not.toHaveBeenCalled()
    expect(within(dialog).queryByText('变更与 Diff')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '刷新' })).toBeNull()

    // Safe merge-back -> 409 MERGE_CONFLICT -> shows conflict repo/files & 1-click "让 Agent 处理合并"
    fireEvent.click(within(dialog).getByRole('button', { name: '安全合并回源' }))
    await within(dialog).findByText('合并回源存在冲突，源工作区已保持干净')
    expect(onLoadWorkspaceDiff).toHaveBeenCalledExactlyOnceWith(branchWorkspace.id, expect.any(AbortSignal))
    expect(onMergeBackWorkspace).toHaveBeenCalledExactlyOnceWith(branchWorkspace.id, { strategy: 'merge', includeNonGit: true })
    expect(within(dialog).getByText(/repo\/controller：handler\.go/)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '删除分支工作区' }))
    expect(within(dialog).getByText(/当前仍有 2 个活跃会话绑定此工作区/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(onDeleteWorkspace).toHaveBeenCalledWith(branchWorkspace.id, false))
    await within(dialog).findByText('当前仍有活跃会话使用该工作区。')
    expect(within(dialog).getByText('服务端新会话')).toBeTruthy()
    expect(within(dialog).getByText(/当前仍有 1 个活跃会话绑定此工作区/)).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: '强制删除' })).toBeNull()
    expect(within(dialog).getByText(/请先关闭活跃会话/)).toBeTruthy()

    // Instead click "让 Agent 处理合并" to verify agent prompt delivery
    fireEvent.click(within(dialog).getByRole('button', { name: '让 Agent 处理合并' }))
    await waitFor(() =>
      expect(onSendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: expect.stringContaining('repo/controller：handler.go'),
        }),
      ),
    )
  })

  it('keeps the session code viewer separate from workspace details', async () => {
    const onLoadWorkspaceDiff = vi.fn()
    const onLoadDiff = vi.fn().mockResolvedValue({
      cwd: branchWorkspace.path, isGitRepo: true, worktree: false, files: [], diff: '', truncated: false,
    })
    render(
      <Conversation
        session={branchSession}
        machine={nodeMachine}
        workspace={branchWorkspace}
        events={[]}
        eventError={null}
        busy={false}
        onAction={vi.fn()}
        onSendMessage={vi.fn()}
        onMachine={vi.fn()}
        onLoadDiff={onLoadDiff}
        onLoadWorkspaceDiff={onLoadWorkspaceDiff}
      />,
    )
    expect(screen.queryByRole('button', { name: '代码变更' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    fireEvent.click(screen.getByRole('button', { name: '代码变更' }))
    await screen.findByRole('dialog', { name: /代码变更/ })
    expect(onLoadDiff).toHaveBeenCalledOnce()
    expect(onLoadWorkspaceDiff).not.toHaveBeenCalled()
  })

  it('stops before merging if the non-Git file check fails', async () => {
    const onMergeBack = vi.fn()
    const loadDiff = vi.fn().mockRejectedValue(new Error('无法检查工作区文件'))
    render(<WorkspaceDetailModal workspace={branchWorkspace} loadDiff={loadDiff} onMergeBack={onMergeBack} close={vi.fn()} />)
    expect(loadDiff).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '安全合并回源' }))
    await screen.findByText('无法检查工作区文件')
    expect(onMergeBack).not.toHaveBeenCalled()
  })

  it('retries dirty workspace deletion with force only after confirmation', async () => {
    const onDelete = vi.fn().mockRejectedValueOnce(new ApiError('有改动', 409, 'WORKSPACE_DIRTY'))
    render(<WorkspaceDetailModal workspace={branchWorkspace} machine={nodeMachine} onDeleteWorkspace={onDelete} close={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '删除分支工作区' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    fireEvent.click(await screen.findByRole('button', { name: '强制删除' }))
    await waitFor(() => expect(onDelete.mock.calls).toEqual([[branchWorkspace.id, false], [branchWorkspace.id, true]]))
  })

  it('keeps force unavailable for unrelated delete conflicts', async () => {
    const onDelete = vi.fn().mockRejectedValue(new ApiError('请先删除子工作区', 409, 'WORKSPACE_HAS_CHILDREN'))
    render(<WorkspaceDetailModal workspace={branchWorkspace} machine={nodeMachine} onDeleteWorkspace={onDelete} close={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '删除分支工作区' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: '强制删除' })).toBeNull()
    expect(onDelete).toHaveBeenCalledWith(branchWorkspace.id, false)
  })

  it('handles 409 ORIGIN_DIRTY guidance and hides Delete button on main workspaces', async () => {
    const onMergeBack = vi.fn().mockRejectedValue(
      new ApiError('源工作区有未提交修改，请先清理后再合并。', 409, 'ORIGIN_DIRTY', { files: ['notes.txt'] }),
    )
    const onAskAgent = vi.fn().mockResolvedValue(true)

    const branchView = render(
      <WorkspaceDetailModal
        workspace={branchWorkspace}
        currentSession={branchSession}
        machine={nodeMachine}
        loadDiff={vi.fn().mockResolvedValue({ ...branchDiff, repos: [], nonGitChanges: [], clean: true })}
        onMergeBack={onMergeBack}
        onDeleteWorkspace={vi.fn()}
        onAskAgent={onAskAgent}
        close={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '安全合并回源' }))
    await screen.findByText('源工作区存在未提交改动，已中止安全合并')
    expect(screen.getByText(/notes\.txt/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '让 Agent 处理合并' }))
    await waitFor(() =>
      expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('ORIGIN_DIRTY')),
    )
    branchView.unmount()

    const loadDiff = vi.fn()
    const askAgent = vi.fn().mockResolvedValue(true)
    render(
      <WorkspaceDetailModal
        workspace={{ ...mainWorkspace, repos: [{ relPath: 'web', branch: 'stable' }] }}
        machine={nodeMachine}
        loadDiff={loadDiff}
        onMergeBack={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onAskAgent={askAgent}
        close={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: '删除分支工作区' })).toBeNull()
    expect(screen.queryByRole('button', { name: '安全合并回源' })).toBeNull()
    expect(screen.getByText('stable')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '让 Agent 合并 / 推送' }))
    await waitFor(() => expect(askAgent).toHaveBeenCalledWith(expect.stringContaining('web')))
    expect(loadDiff).not.toHaveBeenCalled()
  })
})
