import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { Conversation } from './conversation'
import { EnrollmentDialog } from './dialogs'
import { validateAndBuildEnvMap } from './k8s-env-editor'
import { MachineView } from './machine-view'
import { NewConversationPage } from './new-conversation'
import type { AccountPool } from './account-sync-contract'
import type { DeviceProfile } from './device-resource-contract'
import type { LibraryLimits } from './resource-contract'
import type { Machine, Project, ProjectDetail, Session, SessionEvent } from './types'

const limits: LibraryLimits = {
  maxAssetBytes: 16777216,
  maxConfigurationBytes: 262144,
  maxAccountBytes: 268435456,
  maxAssets: 1000,
  maxConfigurations: 1000,
}

const caps = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: false }

const kubeDevice: DeviceProfile = {
  id: 'dev_k3s_nas',
  name: 'NAS · k3s 集群',
  type: 'kubernetes',
  endpoint: 'https://192.168.1.50:6443',
  namespace: 'ai-builder-agents',
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
}

const sshDevice: DeviceProfile = {
  id: 'dev_ssh_1',
  name: '跳板机',
  type: 'ssh',
  endpoint: 'ssh://192.168.1.20:22',
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
}

const codexPool: AccountPool = {
  id: 'pool_codex_1',
  name: 'Codex 研发主力池',
  provider: 'codex',
  accountIds: ['acct_1'],
  strategy: 'quota_first',
  autoFailover: true,
  cooldownMinutes: 30,
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  members: [
    { accountId: 'acct_1', name: 'Codex 主力号', authKind: 'oauth_session', hasPayload: true, healthStatus: 'healthy' },
  ],
}

const standbyClusterMachine: Machine = {
  id: 'cluster_k3s_1',
  ownerId: 'owner',
  kind: 'kubernetes_cluster',
  name: 'NAS · k3s 弹性集群',
  description: '家庭实验室弹性 Agent 池',
  os: 'linux',
  arch: 'amd64',
  version: 'cluster-v1',
  instanceId: 'cluster-inst-1',
  capacity: 4,
  roots: ['/workspace'],
  harnesses: [
    { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: caps },
    { id: 'pi', name: 'Pi', protocol: 'pi-rpc', available: true, capabilities: caps },
  ],
  lastSeen: '2026-12-02T12:00:00Z',
  online: true,
  revoked: false,
  clusterConfig: {
    deviceResourceId: 'dev_k3s_nas',
    namespace: 'ai-builder-agents',
    image: 'ai-builder-agent-worker:latest',
    imagePullPolicy: 'IfNotPresent',
    controllerUrl: 'http://192.168.1.10:24000',
    minReplicas: 0,
    maxReplicas: 4,
    idleTtlSeconds: 600,
    workspaceStorage: 'platform',
    accountPoolIds: { codex: 'pool_codex_1' },
  },
  clusterStatus: {
    desiredReplicas: 0,
    readyReplicas: 0,
    busyReplicas: 0,
    provisioningReplicas: 0,
    relayConnected: true,
    lastReconciledAt: '2026-12-02T12:00:00Z',
    workers: [],
  },
}

const activeClusterMachine: Machine = {
  ...standbyClusterMachine,
  clusterStatus: {
    desiredReplicas: 2,
    readyReplicas: 2,
    busyReplicas: 1,
    provisioningReplicas: 0,
    relayConnected: true,
    lastReconciledAt: '2026-12-02T12:05:00Z',
    workers: [
      {
        workerId: 'wk_1',
        podName: 'aib-worker-cluster-k3s-1-a1b2',
        phase: 'busy',
        online: true,
        activeSessionCount: 1,
        boundAccounts: { codex: 'Codex 主力号' },
        createdAt: '2026-12-02T12:01:00Z',
        lastActiveAt: '2026-12-02T12:04:30Z',
      },
      {
        workerId: 'wk_2',
        podName: 'aib-worker-cluster-k3s-1-c3d4',
        phase: 'ready',
        online: true,
        activeSessionCount: 0,
        createdAt: '2026-12-02T12:02:00Z',
      },
    ],
  },
}

function makeApi() {
  const api = new PlatformApi('http://192.168.1.10:24000')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
  return api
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

describe('Stage 2B K8s Elastic Cluster Machine UI', () => {
  it.each(['FORKSELF_NODE_STATE', 'forkself_controller_url', 'AI_BUILDER_NODE_CONFIG', 'aib_session_id'])('blocks runtime environment overrides for %s', key => {
    const result = validateAndBuildEnvMap([{ id: 'one', key, value: 'override' }])
    expect(result.error).toContain('保留变量')
    expect(result.env).toEqual({})
  })

  it('switches EnrollmentDialog to 创建 K8s 弹性计划, inserts platform variables into env, and submits createClusterMachine with zero native title attrs', async () => {
    const api = makeApi()
    vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [kubeDevice, sshDevice], limits })
    vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [codexPool] })
    vi.spyOn(api, 'configurationVariables').mockResolvedValue({
      version: 1,
      variables: [
        { name: 'team_region', secret: false, value: 'ap-southeast-1' },
        { name: 'deploy_token', secret: true, hasValue: true },
      ],
      builtins: [{ name: 'platform.origin', description: '平台根地址', defaultValue: 'http://192.168.1.10:24000' }],
      machineOrigins: {},
    })
    const createCluster = vi.spyOn(api, 'createClusterMachine').mockResolvedValue({ machine: standbyClusterMachine })
    const onClusterCreated = vi.fn()
    const close = vi.fn()

    const { container } = render(
      <EnrollmentDialog api={api} close={close} onClusterCreated={onClusterCreated} />,
    )

    // Switch top segmented tab to 创建 K8s 弹性计划
    fireEvent.click(screen.getByRole('tab', { name: '创建 K8s 弹性计划' }))
    const dialog = await screen.findByRole('dialog', { name: '创建 K8s 弹性计划' })

    // Wait for Kubernetes device list & account pools to load
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /^关联 Kubernetes 集群/ }).textContent).toContain('NAS · k3s 集群'),
    )
    expect(within(dialog).getByRole('button', { name: /^Codex 集群账号池/ })).toBeTruthy()

    // Fill cluster name, add custom env via 插入平台变量, & bind Codex pool
    fireEvent.change(within(dialog).getByLabelText(/集群节点名称/), { target: { value: 'NAS · k3s 弹性集群' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '插入平台变量' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /\{\{secret\.deploy_token\}\}/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '插入平台变量' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /\{\{platform\.origin\}\}/ }))
    fireEvent.change(within(dialog).getByLabelText(/最大并发 Pod/), { target: { value: '6' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Codex 集群账号池/ }))
    fireEvent.click(await within(dialog).findByRole('option', { name: /Codex 研发主力池/ }))

    // Zero native title attributes inside the cluster dialog
    expect(container.querySelectorAll('[title]')).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: '创建弹性集群' }))

    await waitFor(() =>
      expect(createCluster).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'NAS · k3s 弹性集群',
          clusterConfig: expect.objectContaining({
            deviceResourceId: 'dev_k3s_nas',
            namespace: 'ai-builder-agents',
            image: 'forkself-node-worker:latest',
            imagePullPolicy: 'IfNotPresent',
            controllerUrl: 'http://192.168.1.10:24000',
            env: { DEPLOY_TOKEN: '{{secret.deploy_token}}', PLATFORM_ORIGIN: '{{platform.origin}}' },
            minReplicas: 0,
            maxReplicas: 6,
            idleTtlSeconds: 600,
            workspaceStorage: 'platform',
            accountPoolIds: { codex: 'pool_codex_1' },
          }),
        }),
        expect.any(AbortSignal),
      ),
    )
    expect(onClusterCreated).toHaveBeenCalledWith(standbyClusterMachine)
    expect(close).toHaveBeenCalled()
  })

  it('switches EnrollmentDialog to 创建 K8s 常用节点 and submits createK8sNodeMachine as a stateful workstation', async () => {
    const api = makeApi()
    vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [{ ...kubeDevice, namespace: undefined }], limits })
    vi.spyOn(api, 'configurationVariables').mockResolvedValue({
      version: 1,
      variables: [{ name: 'node_role', secret: false, value: 'devbox' }],
      builtins: [],
      machineOrigins: {},
    })
    const createdNode: Machine = {
      id: 'machine_k8s_node_1',
      ownerId: 'owner',
      name: 'NAS · 主力开发节点',
      os: 'linux',
      arch: 'amd64',
      version: '1',
      instanceId: 'inst_1',
      capacity: 6,
      roots: ['/workspace'],
      harnesses: standbyClusterMachine.harnesses,
      lastSeen: '2026-12-03T00:00:00Z',
      online: true,
      revoked: false,
      k8sNodeConfig: {
        deviceResourceId: 'dev_k3s_nas',
        namespace: 'forkself-agents',
        image: 'forkself-node-worker:latest',
        imagePullPolicy: 'IfNotPresent',
        controllerUrl: 'http://192.168.1.10:24000',
        capacity: 6,
        storageSizeGiB: 30,
        env: { NODE_ROLE: '{{var.node_role}}' },
      },
      k8sNodeStatus: {
        workloadName: 'aib-node-k8s-node-1',
        phase: 'ready',
        relayConnected: true,
      },
    }
    const createNode = vi.spyOn(api, 'createK8sNodeMachine').mockResolvedValue({ machine: createdNode })
    vi.spyOn(api, 'reconcileClusterMachine').mockResolvedValue({ machine: createdNode })
    const onClusterCreated = vi.fn()
    const close = vi.fn()

    const { container } = render(
      <EnrollmentDialog api={api} close={close} initialMode="k8s-node" onClusterCreated={onClusterCreated} />,
    )

    const dialog = await screen.findByRole('dialog', { name: '创建 K8s 常用节点' })
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /^关联 Kubernetes 集群/ }).textContent).toContain('NAS · k3s 集群'),
    )

    fireEvent.change(within(dialog).getByLabelText(/常用节点名称/), { target: { value: 'NAS · 主力开发节点' } })
    fireEvent.change(within(dialog).getByLabelText(/专属 PVC 持久盘/), { target: { value: '30' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '插入平台变量' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /\{\{var\.node_role\}\}/ }))

    expect(container.querySelectorAll('[title]')).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: '创建 K8s 常用节点' }))

    await waitFor(() =>
      expect(createNode).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'NAS · 主力开发节点',
          k8sNodeConfig: expect.objectContaining({
            deviceResourceId: 'dev_k3s_nas',
            namespace: 'forkself-agents',
            image: 'forkself-node-worker:latest',
            capacity: 6,
            storageSizeGiB: 30,
            env: { NODE_ROLE: '{{var.node_role}}' },
          }),
        }),
        expect.any(AbortSignal),
      ),
    )
    expect(onClusterCreated).toHaveBeenCalledWith(createdNode)
    expect(close).toHaveBeenCalled()
  })

  it('renders MachineView standby 0/4 state, live Worker Pods list, 同步扩缩容, and 集群配置 editing', async () => {
    const api = makeApi()
    vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [kubeDevice], limits })
    vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [codexPool] })
    const reconcile = vi.spyOn(api, 'reconcileClusterMachine').mockResolvedValue({ machine: activeClusterMachine })
    const updateCluster = vi.spyOn(api, 'updateClusterMachine').mockResolvedValue({
      machine: {
        ...activeClusterMachine,
        clusterConfig: { ...activeClusterMachine.clusterConfig!, maxReplicas: 8, idleTtlSeconds: 900 },
      },
    })
    const onClusterUpdated = vi.fn()

    const baseProps = {
      api,
      resource: { kind: 'machine' as const, machineId: standbyClusterMachine.id, section: 'details' as const },
      projects: [],
      projectDetails: {},
      sessions: [],
      currentUserId: 'owner',
      accountPools: [codexPool],
      onLoadProject: vi.fn(),
      onInspect: vi.fn(),
      onStartChat: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenSession: vi.fn(),
      onNavigate: vi.fn(),
      onBack: vi.fn(),
      onSettings: vi.fn(),
      onClusterUpdated,
    }

    const view = render(<MachineView {...baseProps} machine={standbyClusterMachine} />)

    // Standby 0/4 state
    expect(screen.getByText('弹性待命')).toBeTruthy()
    expect(screen.getByText('0 / 4')).toBeTruthy()
    expect(screen.getByText('平台加密归档')).toBeTruthy()
    expect(screen.getByText(/当前处于 0 副本零开销待命状态/)).toBeTruthy()
    expect(screen.getByText('Codex：Codex 研发主力池')).toBeTruthy()
    // Zero native HTML title attributes on MachineView
    expect(view.container.querySelectorAll('[title]')).toHaveLength(0)

    // Trigger 同步扩缩容
    fireEvent.click(screen.getByRole('button', { name: '同步扩缩容' }))
    await waitFor(() => expect(reconcile).toHaveBeenCalledWith('cluster_k3s_1'))
    expect(onClusterUpdated).toHaveBeenCalledWith(activeClusterMachine)

    // Rerender with live Worker Pods
    view.rerender(<MachineView {...baseProps} machine={activeClusterMachine} />)
    expect(screen.getByText('弹性运行中')).toBeTruthy()
    expect(screen.getByText('2 / 4')).toBeTruthy()
    expect(screen.getByText('aib-worker-cluster-k3s-1-a1b2')).toBeTruthy()
    expect(screen.getByText('aib-worker-cluster-k3s-1-c3d4')).toBeTruthy()
    expect(screen.getByText('运行中')).toBeTruthy()
    expect(screen.getByText('空闲就绪')).toBeTruthy()
    expect(screen.getByText('Codex：Codex 主力号')).toBeTruthy()

    // Open 弹性配置 edit modal and update config
    fireEvent.click(screen.getByRole('button', { name: '弹性配置' }))
    const editDialog = await screen.findByRole('dialog', { name: /编辑集群配置/ })
    fireEvent.change(within(editDialog).getByLabelText(/最大并发 Pod/), { target: { value: '8' } })
    fireEvent.change(within(editDialog).getByLabelText(/空闲回收时长/), { target: { value: '900' } })
    fireEvent.click(within(editDialog).getByRole('button', { name: '保存集群配置' }))

    await waitFor(() =>
      expect(updateCluster).toHaveBeenCalledWith(
        'cluster_k3s_1',
        expect.objectContaining({
          name: 'NAS · k3s 弹性集群',
          clusterConfig: expect.objectContaining({
            namespace: 'ai-builder-agents',
            image: 'ai-builder-agent-worker:latest',
            maxReplicas: 8,
            idleTtlSeconds: 900,
          }),
        }),
        expect.any(AbortSignal),
      ),
    )
  })

  it('enables starting a conversation on a 0-replica kubernetes_cluster machine in NewConversationPage (personal & project scope)', async () => {
    const project: Project = {
      id: 'proj_elastic',
      name: 'Elastic App',
      ownerId: 'owner',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
      myRole: 'owner',
    }
    const projectDetails: Record<string, ProjectDetail> = {
      proj_elastic: {
        project,
        members: [],
        locations: [],
      },
    }
    const onStart = vi.fn().mockResolvedValue(true)

    const view = render(
      <NewConversationPage
        machines={[standbyClusterMachine]}
        sessions={[]}
        projects={[project]}
        projectDetails={projectDetails}
        currentUserId="owner"
        draft="帮我检查构建流水线"
        onDraftChange={vi.fn()}
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    // Reassuring standby hint shown when 0 replicas are running
    expect(screen.getByText('当前集群处于 0 副本待命，发送后将自动拉起弹性 Pod 并同步仓库与账号池。')).toBeTruthy()

    const submitBtn = screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement
    expect(submitBtn.disabled).toBe(false)
    fireEvent.click(submitBtn)

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith(
        expect.objectContaining({
          machineId: 'cluster_k3s_1',
          harnessId: 'codex',
          cwd: '/workspace',
        }),
        expect.objectContaining({ text: '帮我检查构建流水线' }),
      ),
    )

    // Switch to project scope -> auto-resolves /workspace/.aib-workspaces/projects/proj_elastic and stays enabled
    onStart.mockClear()
    view.rerender(
      <NewConversationPage
        machines={[standbyClusterMachine]}
        sessions={[]}
        projects={[project]}
        projectDetails={projectDetails}
        currentUserId="owner"
        initialProjectId="proj_elastic"
        draft="同步项目并运行测试"
        onDraftChange={vi.fn()}
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    const submitProjBtn = screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement
    expect(submitProjBtn.disabled).toBe(false)
    fireEvent.click(submitProjBtn)

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith(
        expect.objectContaining({
          machineId: 'cluster_k3s_1',
          projectId: 'proj_elastic',
          cwd: '/workspace/.aib-workspaces/projects/proj_elastic',
        }),
        expect.objectContaining({ text: '同步项目并运行测试' }),
      ),
    )
  })

  it('renders platformArchived badge and platform_context_restored notice in Conversation', () => {
    const session: Session = {
      id: 'sess_cluster_1',
      machineId: 'cluster_k3s_1',
      harnessId: 'codex',
      cwd: '/workspace',
      title: '弹性会话还原测试',
      status: 'idle',
      platformArchived: true,
      archiveUpdatedAt: '2026-12-02T12:00:00Z',
      capabilities: caps,
      createdAt: '2026-12-02T11:00:00Z',
      updatedAt: '2026-12-02T12:00:00Z',
    }
    const events: SessionEvent[] = [
      {
        eventId: 'ev_restore_1',
        sessionId: session.id,
        sequence: 1,
        type: 'notice',
        text: '已在新拉起的 Worker Pod 中还原平台加密归档并恢复原生线程。',
        data: {
          kind: 'platform_context_restored',
          mode: 'native_resume',
          podName: 'aib-worker-cluster-k3s-1-e5f6',
        },
        createdAt: '2026-12-02T12:01:00Z',
      },
    ]

    const { container } = render(
      <Conversation
        session={session}
        machine={activeClusterMachine}
        events={events}
        historyReady
        eventError={null}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        onMachine={vi.fn()}
      />,
    )

    expect(screen.getByText('平台已归档')).toBeTruthy()
    const restoredEl = container.querySelector('.platform-restored-notice')
    expect(restoredEl).toBeTruthy()
    expect(restoredEl?.textContent).toContain('已在新拉起的 Worker Pod 中还原平台加密归档并恢复原生线程。')
    expect(restoredEl?.textContent).toContain('原生会话还原')
    expect(restoredEl?.textContent).toContain('aib-worker-cluster-k3s-1-e5f6')
  })

  it('supports Mode-A shared PVC (RWO with maxReplicas > 1, RWX option, and optional existingPvcName) in ClusterMachineModal and ClusterMachinePanel', async () => {
    const api = new PlatformApi('https://controller.example.test')
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
    const exampleKubeDevice: DeviceProfile = {
      id: 'dev_k3s_example',
      name: '示例 K3s 集群',
      type: 'kubernetes',
      endpoint: 'https://k3s.example.test:6443',
      namespace: 'ai-builder-agents',
      version: 1,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
    }
    vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [exampleKubeDevice], limits })
    vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [] })
    vi.spyOn(api, 'configurationVariables').mockResolvedValue({ version: 1, variables: [], builtins: [], machineOrigins: {} })

    const pvcClusterMachine: Machine = {
      ...standbyClusterMachine,
      id: 'cluster_pvc_mode_a',
      name: 'Mode-A K3s 共享盘集群',
      clusterConfig: {
        deviceResourceId: exampleKubeDevice.id,
        namespace: 'ai-builder-agents',
        image: 'registry.example.test/ai-builder-agent-worker:latest',
        imagePullPolicy: 'IfNotPresent',
        controllerUrl: 'https://controller.example.test',
        minReplicas: 0,
        maxReplicas: 6,
        idleTtlSeconds: 600,
        workspaceStorage: 'pvc',
        workspaceStorageAccessMode: 'rwo',
        existingPvcName: 'shared-workspaces-pvc',
        storageSizeGiB: 40,
      },
    }
    const createCluster = vi.spyOn(api, 'createClusterMachine').mockResolvedValue({ machine: pvcClusterMachine })
    const onClusterCreated = vi.fn()
    const close = vi.fn()

    const { container } = render(
      <EnrollmentDialog api={api} close={close} initialMode="cluster" onClusterCreated={onClusterCreated} />,
    )

    const dialog = await screen.findByRole('dialog', { name: '创建 K8s 弹性计划' })
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /^关联 Kubernetes 集群/ }).textContent).toContain('示例 K3s 集群'),
    )

    fireEvent.change(within(dialog).getByLabelText(/集群节点名称/), { target: { value: 'Mode-A K3s 共享盘集群' } })
    fireEvent.change(within(dialog).getByLabelText(/Worker 容器镜像/), { target: { value: 'registry.example.test/ai-builder-agent-worker:latest' } })
    fireEvent.change(within(dialog).getByLabelText(/最大并发 Pod/), { target: { value: '6' } })

    // Switch storage to PVC and verify Mode-A RWO + RWX + existingPvcName controls without blocking maxReplicas > 1
    expect(within(dialog).getByRole('button', { name: /平台归档持久化/ }).textContent).toContain('16 MiB')
    const persistent = within(dialog).getByRole('button', { name: /Kubernetes PVC 共享持久卷/ })
    expect(persistent.textContent).toContain('只归档原生会话')
    fireEvent.click(persistent)
    const accessPicker = within(dialog).getByRole('button', { name: /^PVC 访问模式/ })
    expect(accessPicker.textContent).toContain('单节点共享 (RWO)')
    fireEvent.click(accessPicker)
    expect(screen.getByRole('option', { name: /单节点共享 \(RWO\)/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /多节点共享 \(RWX\)/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /单节点共享 \(RWO\)/ }))

    fireEvent.change(within(dialog).getByLabelText(/复用已有 PVC 名称/), { target: { value: 'shared-workspaces-pvc' } })
    expect(container.querySelectorAll('[title]')).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: '创建弹性集群' }))
    await waitFor(() =>
      expect(createCluster).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Mode-A K3s 共享盘集群',
          clusterConfig: expect.objectContaining({
            maxReplicas: 6,
            workspaceStorage: 'pvc',
            workspaceStorageAccessMode: 'rwo',
            existingPvcName: 'shared-workspaces-pvc',
            storageSizeGiB: 40,
          }),
        }),
        expect.any(AbortSignal),
      ),
    )

    cleanup()
    render(
      <MachineView
        api={api}
        machine={pvcClusterMachine}
        resource={{ kind: 'machine', machineId: pvcClusterMachine.id, section: 'details' }}
        projects={[]}
        projectDetails={{}}
        sessions={[]}
        currentUserId="owner"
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
    expect(screen.getByText('PVC 共享卷 (单节点共享 RWO · 复用 shared-workspaces-pvc)')).toBeTruthy()
  })
})
