import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceProfile } from './device-resource-contract'
import { CaseLedgerPanel } from './case-ledger-panel'
import { ProjectView } from './project-view'
import { bootstrapProjectResidentTeam, DEFAULT_PROJECT_RESIDENT_NAME } from './resident-agent-bootstrap'
import { ResidentAgentModal } from './resident-agent-modal'
import type { Case, CreateResidentAgentInput, InspectResult, Machine, Project, ResidentAgent, Session, WorkspaceProbeResponse } from './types'

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value() {
      this.setAttribute('open', '')
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value() {
      this.removeAttribute('open')
    },
  })
})

const sampleMachine: Machine = {
  id: 'machine_1',
  ownerId: 'user_1',
  name: '开发机 A',
  os: 'linux',
  arch: 'amd64',
  version: '1.0',
  instanceId: 'inst_1',
  capacity: 4,
  roots: ['/srv'],
  harnesses: [
    {
      id: 'codex',
      name: 'Codex',
      protocol: 'codex-app-server',
      available: true,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
    },
    {
      id: 'claude',
      name: 'Claude Code',
      protocol: 'acp',
      available: true,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
    },
  ],
  lastSeen: '2026-12-07T00:00:00Z',
  online: true,
  revoked: false,
}

const ownedDevices: DeviceProfile[] = [
  {
    id: 'res_ssh_prod',
    name: '生产 SSH 堡垒机',
    type: 'ssh',
    endpoint: 'ops@ssh.example.test:22',
    version: 1,
    createdAt: '2026-12-07T00:00:00Z',
    updatedAt: '2026-12-07T00:00:00Z',
  },
  {
    id: 'res_k8s_dev',
    name: '测试 K8s 集群',
    type: 'kubernetes',
    endpoint: 'https://k8s.example.test:6443',
    version: 1,
    createdAt: '2026-12-07T00:00:00Z',
    updatedAt: '2026-12-07T00:00:00Z',
  },
]

describe('ResidentAgentModal upgraded controls & duty mode', () => {
  it('binds devices with Radix Checkbox/Select using natural Chinese copy (no raw English enum parens)', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()

    render(
      <ResidentAgentModal
        scope="personal"
        siblingAgents={[]}
        machines={[sampleMachine]}
        devices={ownedDevices}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    )

    fireEvent.change(screen.getByLabelText(/名称/), { target: { value: '我的个人运维管家' } })
    fireEvent.click(screen.getByRole('button', { name: '排障自愈' }))

    // Check SSH device via Radix Checkbox
    const sshCheckbox = screen.getByRole('checkbox', { name: /生产 SSH 堡垒机/ })
    fireEvent.click(sshCheckbox)
    expect(document.body.textContent).not.toContain('(read_only)')
    expect(document.body.textContent).not.toContain('(ask)')
    expect(document.body.textContent).not.toContain('(allow)')

    // Open Radix Select for SSH permission and pick pure Chinese option
    fireEvent.click(screen.getByRole('combobox', { name: /生产 SSH 堡垒机 权限档位/ }))
    fireEvent.click(screen.getByRole('option', { name: '只读查日志' }))

    // Check K8s device and switch permission to allow
    const k8sCheckbox = screen.getByRole('checkbox', { name: /测试 K8s 集群/ })
    fireEvent.click(k8sCheckbox)
    fireEvent.click(screen.getByRole('combobox', { name: /测试 K8s 集群 权限档位/ }))
    fireEvent.click(screen.getByRole('option', { name: '允许自动执行' }))

    fireEvent.click(screen.getByRole('button', { name: '创建分身' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      scope: 'personal',
      name: '我的个人运维管家',
      roleKind: 'healer',
      boundDevices: [
        { deviceId: 'res_ssh_prod', mode: 'read_only' },
        { deviceId: 'res_k8s_dev', mode: 'allow' },
      ],
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each(['personal', 'project'] as const)('binds a delegated %s conversation without extra permissions or a new parent', async (scope) => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    const session: Session = {
      id: 'child', machineId: sampleMachine.id, harnessId: 'codex', cwd: '/srv', title: '巡检',
      status: 'idle', createdAt: sampleMachine.lastSeen, updatedAt: sampleMachine.lastSeen,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
      parentSessionId: 'parent', delegationDepth: 1, residentManagement: true,
    }
    const memoryScopes = vi.fn()
    const projectId = scope === 'project' ? 'proj_1' : undefined
    render(<ResidentAgentModal scope={scope} projectId={projectId} bindSession={session} api={{ memoryScopes }}
      siblingAgents={[]} machines={[sampleMachine]} onSubmit={onSubmit} onClose={vi.fn()} />)
    expect(screen.queryByRole('group', { name: '自动化能力授权' })).toBeNull()
    expect(screen.getByText(/保留原来的派发关系/)).toBeTruthy()
    expect(screen.getByText(/撤销这条对话的分身管理权限/)).toBeTruthy()
    expect(screen.queryByText('允许分身维护个人空间记忆')).toBeNull()
    expect(screen.queryByText('职责定位')).toBeNull()
    expect(memoryScopes).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认绑定' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce())
    expect(onSubmit.mock.calls[0][0]).toEqual({
      bindSessionId: session.id, scope, projectId, roleKind: 'specialist', name: session.title, enabled: true, sortOrder: 0,
    })
  })

  it('promotes an existing conversation in place and allows only explicitly granted memory', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    const session: Session = {
      id: 'session_abc', machineId: sampleMachine.id, harnessId: 'codex', cwd: '/srv', title: '长期工作',
      status: 'idle', createdAt: sampleMachine.lastSeen, updatedAt: sampleMachine.lastSeen,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
    }
    const memoryScopes = vi.fn().mockResolvedValue({ scopes: [
      { scope: 'library', libraryId: 'memlib_1', name: '工作笔记', role: 'owner' },
      { scope: 'library', libraryId: 'memlib_2', name: '其他人的库', role: 'editor' },
    ] })
    render(<ResidentAgentModal scope="personal" bindSession={session} api={{ memoryScopes }}
      siblingAgents={[]} machines={[sampleMachine]} onSubmit={onSubmit} onClose={vi.fn()} />)
    expect(screen.queryByText('立即开启第一段对话')).toBeNull()
    fireEvent.click(await screen.findByText('独立记忆库'))
    expect(screen.queryByText('其他人的库')).toBeNull()
    fireEvent.click(await screen.findByText('工作笔记'))
    fireEvent.click(screen.getByText('允许分身维护个人空间记忆'))
    fireEvent.click(screen.getByRole('button', { name: '确认绑定' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const payload = onSubmit.mock.calls[0][0]
    expect(payload).toMatchObject({ bindSessionId: session.id, name: session.title, roleKind: 'router',
      personalMemoryWrite: true, memoryLibraryBindings: [{ libraryId: 'memlib_1', mode: 'read' }] })
    expect(payload).not.toHaveProperty('openSession')
    expect(payload).not.toHaveProperty('automationScopes')
    expect(payload).not.toHaveProperty('harnessId')
  })

  it('supports explicit automationScopes on personal router resident without legacy duty mode form', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)

    render(
      <ResidentAgentModal
        scope="personal"
        siblingAgents={[]}
        machines={[sampleMachine]}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )

    expect(screen.queryByRole('switch', { name: /开启自动值班/ })).toBeNull()
    fireEvent.change(screen.getByLabelText(/名称/), { target: { value: '个人总管' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '允许查询项目、转交需求及委派后台事项' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '允许起草与预演自动化配置' }))

    fireEvent.click(screen.getByRole('button', { name: '创建分身' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      scope: 'personal',
      name: '个人总管',
      roleKind: 'router',
      automationScopes: ['project_delegate', 'automation_config'],
    })
  })

  it.each([
    { restricted: true, enabled: false, toggle: false },
    { restricted: false, enabled: false, toggle: false },
    { restricted: false, enabled: true, toggle: false },
    { restricted: false, enabled: true, toggle: true },
    { restricted: false, enabled: false, toggle: true },
  ])('keeps project specialist grants explicit and editable only when permitted %o', async ({ restricted, enabled, toggle }) => {
    const agent: ResidentAgent = {
      id: 'expert', ownerId: 'me', name: '专家', scope: 'project', projectId: 'proj_1', roleKind: 'specialist',
      activeSessionId: 'bound', epoch: 1, enabled: true, sortOrder: 0, restrictedAutomation: restricted,
      automationScopes: enabled ? ['automation_config'] : [], createdAt: sampleMachine.lastSeen, updatedAt: sampleMachine.lastSeen,
    }
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<ResidentAgentModal scope="project" projectId="proj_1" editingAgent={agent} siblingAgents={[agent]}
      machines={[sampleMachine]} onClose={vi.fn()} onSubmit={onSubmit} />)
    expect(screen.queryByRole('checkbox', { name: /允许查询项目/ })).toBeNull()
    if (restricted) expect(screen.queryByRole('group', { name: '自动化能力授权' })).toBeNull()
    else {
      const grant = screen.getByRole('checkbox', { name: '允许起草与预演自动化配置' })
      expect(grant.getAttribute('aria-checked')).toBe(String(enabled))
      if (toggle) fireEvent.click(grant)
    }
    fireEvent.change(screen.getByLabelText(/^名称/), { target: { value: '有新名称' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce())
    const patch = onSubmit.mock.calls[0][0]
    if (toggle) expect(patch.automationScopes).toEqual(enabled ? null : ['automation_config'])
    else expect(patch).not.toHaveProperty('automationScopes')
  })

  it('probes discovered models/thinking options, browses directories, and offers rollover on runtime change', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    const onInspectCatalog = vi.fn().mockResolvedValue({
      kind: 'catalog',
      capabilities: { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true },
      models: [
        {
          id: 'gpt-5-codex',
          name: 'GPT-5 Codex',
          configOptions: [
            {
              id: 'reasoning_effort',
              name: '思考强度',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'medium', name: '标准思考' },
                { value: 'high', name: '深度思考' },
              ],
            },
          ],
        },
      ],
    } satisfies InspectResult)
    const onProbeWorkspace = vi.fn().mockResolvedValue({
      roots: ['/srv'],
      currentCwd: '/srv',
      entries: [{ name: 'ai-builder', path: '/srv/ai-builder', isGitRepo: true, gitBranch: 'main' }],
    } satisfies WorkspaceProbeResponse)

    const editingAgent: ResidentAgent = {
      id: 'agt_existing',
      scope: 'project',
      projectId: 'proj_1',
      ownerId: 'user_1',
      name: '值班节点',
      roleKind: 'healer',
      enabled: true,
      sortOrder: 0,
      machineId: 'machine_1',
      harnessId: 'codex',
      cwd: '/srv/old',
      activeSessionId: 'sess_active_1',
      epoch: 2,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }

    render(
      <ResidentAgentModal
        scope="project"
        projectId="proj_1"
        editingAgent={editingAgent}
        siblingAgents={[editingAgent]}
        machines={[sampleMachine]}
        onInspectCatalog={onInspectCatalog}
        onProbeWorkspace={onProbeWorkspace}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )

    await waitFor(() => expect(onInspectCatalog).toHaveBeenCalled())

    // Pick discovered model & thinking effort
    fireEvent.click(screen.getByRole('combobox', { name: '优先模型' }))
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5 Codex' }))
    fireEvent.click(screen.getByRole('combobox', { name: '思考强度' }))
    fireEvent.click(screen.getByRole('option', { name: '深度思考' }))

    // Browse directory & pick /srv/ai-builder -> triggers rollover prompt
    fireEvent.click(screen.getByRole('button', { name: '浏览目录' }))
    await waitFor(() => expect(screen.getByText('ai-builder')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '选择' }))

    // Rollover switch appears because cwd changed on active session
    const rolloverCheckbox = await screen.findByRole('checkbox', { name: '保存后立即开启新对话' })
    fireEvent.click(rolloverCheckbox)

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      cwd: '/srv/ai-builder',
      modelId: 'gpt-5-codex',
      configOptions: { reasoning_effort: 'high' },
    })
    expect(onSubmit.mock.calls[0][1]).toBe('agt_existing')
    expect(onSubmit.mock.calls[0][2]).toEqual({ rolloverAfterSave: true })
  })

  it('invokes unstable inline onInspectCatalog exactly once when parent re-renders on inspect, renders thinking options, and omits ? help icons', async () => {
    const inspectSpy = vi.fn().mockResolvedValue({
      kind: 'catalog',
      capabilities: { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true },
      models: [
        {
          id: 'gpt-5-codex',
          name: 'GPT-5 Codex',
          isDefault: true,
          configOptions: [
            {
              id: 'reasoning_effort',
              name: '思考强度',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'medium', name: '标准思考' },
                { value: 'high', name: '深度思考' },
              ],
            },
          ],
        },
      ],
    } satisfies InspectResult)

    function StatefulHost() {
      const [renderTick, setRenderTick] = useState(0)
      return (
        <div data-tick={renderTick}>
          <ResidentAgentModal
            scope="project"
            projectId="proj_1"
            siblingAgents={[]}
            machines={[{ ...sampleMachine, harnesses: [...sampleMachine.harnesses] }]}
            defaultMachineId="machine_1"
            defaultHarnessId="codex"
            onInspectCatalog={(m, h, c, signal) => {
              setRenderTick((t) => t + 1)
              return inspectSpy(m, h, c, signal)
            }}
            onClose={vi.fn()}
            onSubmit={vi.fn().mockResolvedValue(undefined)}
          />
        </div>
      )
    }

    render(<StatefulHost />)

    // Thinking effort selector appears stably after single inspect
    expect(await screen.findByRole('combobox', { name: '思考强度' })).toBeTruthy()
    expect(inspectSpy).toHaveBeenCalledTimes(1)

    // Verify discovered model is selectable and no ? tooltip icons exist in ResidentAgentModal
    fireEvent.click(screen.getByRole('combobox', { name: '优先模型' }))
    expect(screen.getByRole('option', { name: 'GPT-5 Codex' })).toBeTruthy()
    expect(document.querySelector('.field-help-trigger')).toBeNull()
  })

})

describe('CaseLedgerPanel & ProjectView cases', () => {
  const sampleProject: Project = {
    id: 'proj_1',
    name: 'AI Builder',
    ownerId: 'user_1',
    createdAt: '2026-12-07T00:00:00Z',
    updatedAt: '2026-12-07T00:00:00Z',
    myRole: 'owner',
  }

  const sampleCase: Case = {
    id: 'case_101',
    title: '修复切换标签页滚动跳动',
    scope: { scope: 'project', id: 'proj_1' },
    status: 'waiting_human',
    nodeId: 'review',
    attempt: 2,
    queueReason: '',
    lastSeq: 6,
    updatedAt: '2026-12-10T10:30:00Z',
    sourceSessionId: 'sess_origin',
  }

  it('displays active cases, Fact vs Claim timeline, DecisionPacket options, and takeover actions', async () => {
    const onLoadCaseDetail = vi.fn().mockResolvedValue({
      case: sampleCase,
      protocolId: 'code-change/v1',
      protocolHash: 'a'.repeat(64),
      configVersion: 2,
      children: [],
      dependsOn: [],
      integrationBranch: 'aib/case-case_101',
      decisionPacket: {
        id: 'case_101:6',
        caseId: 'case_101',
        attempt: 2,
        nodeId: 'review',
        expectedSeq: 6,
        reason: '批准已验收的提交？',
        facts: [{ seq: 5, kind: 'script_exit', label: '单测校验', value: 0 }],
        options: [
          { id: 'approve', label: '批准确认', description: '确认本轮验收通过' },
          { id: 'reject', label: '打回修改', description: '结束本轮' },
        ],
        status: 'pending',
      },
    })
    const onLoadCaseEvents = vi.fn().mockResolvedValue({
      items: [
        {
          caseId: 'case_101',
          seq: 4,
          attempt: 2,
          type: 'case.claim_recorded',
          idempotencyKey: 'k4',
          payloadHash: '0'.repeat(64),
          actor: { kind: 'session', id: 's_w1' },
          payload: { summary: '已修复标签页滚动问题', candidateCommit: 'abcdef123456' },
          recordedAt: '2026-12-10T10:20:00Z',
        },
        {
          caseId: 'case_101',
          seq: 5,
          attempt: 2,
          type: 'case.fact_recorded',
          idempotencyKey: 'k5',
          payloadHash: '1'.repeat(64),
          actor: { kind: 'node', id: 'm1' },
          payload: { kind: 'script_exit', nodeId: 'verify', values: { exitCode: 0 } },
          recordedAt: '2026-12-10T10:25:00Z',
        },
      ],
      nextAfterSeq: 5,
    })
    const onDecideCase = vi.fn().mockResolvedValue({ caseId: 'case_101', seq: 7, status: 'succeeded' })
    const onTakeoverCase = vi.fn().mockResolvedValue({
      caseId: 'case_101',
      seq: 8,
      status: 'blocked',
      workspaceId: 'ws_1',
      branch: 'aib/case-case_101',
      candidate: 'abcdef123456',
    })

    render(
      <CaseLedgerPanel
        cases={[sampleCase]}
        onLoadCaseDetail={onLoadCaseDetail}
        onLoadCaseEvents={onLoadCaseEvents}
        onDecideCase={onDecideCase}
        onTakeoverCase={onTakeoverCase}
      />,
    )

    expect(screen.getByText('修复切换标签页滚动跳动')).toBeTruthy()
    expect(screen.getByText('第 2 轮')).toBeTruthy()
    expect(screen.getByText('待确认')).toBeTruthy()

    fireEvent.click(screen.getByRole('listitem'))
    await waitFor(() => expect(onLoadCaseDetail).toHaveBeenCalledWith('case_101', expect.any(AbortSignal)))
    expect(await screen.findByText('批准已验收的提交？')).toBeTruthy()
    expect(screen.getByText('已修复标签页滚动问题')).toBeTruthy()
    expect(screen.getByText('退出码：0（正常退出）')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('操作备注（选填）'), { target: { value: '验收通过' } })
    fireEvent.click(screen.getByRole('button', { name: '打回修改' }))
    await waitFor(() =>
      expect(onDecideCase).toHaveBeenCalledWith('case_101', {
        packetId: 'case_101:6',
        expectedSeq: 6,
        optionId: 'reject',
        comment: '验收通过',
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: '人工接管' }))
    await waitFor(() => expect(onTakeoverCase).toHaveBeenCalledWith('case_101'))
    expect(await screen.findByText(/已停止自动执行并转交人工接管/)).toBeTruthy()
  })

  it('renders project cases on overview tab and resident rollover on settings tab', async () => {
    const onBootstrapResidentTeam = vi.fn().mockResolvedValue(undefined)
    const onCreateResidentAgent = vi.fn()
    const onRolloverResidentAgent = vi.fn()

    const view = render(
      <ProjectView
        project={sampleProject}
        detail={{ project: sampleProject, members: [], locations: [] }}
        detailLoading={false}
        detailError={null}
        machines={[sampleMachine]}
        sessions={[]}
        currentUserId="user_1"
        origin="https://controller.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        residentAgents={[]}
        caseBoard={<section>Case 列表</section>}
        onUpdateProject={vi.fn()}
        onCreateResidentAgent={onCreateResidentAgent}
        onBootstrapResidentTeam={onBootstrapResidentTeam}
        onRolloverResidentAgent={onRolloverResidentAgent}
      />,
    )

    expect(screen.getByText('Case 列表')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    expect(screen.getByText('按需启动独立总控')).toBeTruthy()
    expect(screen.getByText(/项目所有者委托的业务问题.*负责人主动上报或无法接手.*总控上报或无法接手时转交本人/)).toBeTruthy()
    expect(screen.queryByText(/默认延迟 60 秒/)).toBeNull()
    const bootstrapBtn = screen.getByRole('button', { name: '使用默认分身' })
    fireEvent.click(bootstrapBtn)
    await waitFor(() => expect(onBootstrapResidentTeam).toHaveBeenCalledTimes(1))

    const team: ResidentAgent[] = [
      {
        id: 'agt_h',
        scope: 'project',
        projectId: 'proj_1',
        ownerId: 'user_1',
        name: DEFAULT_PROJECT_RESIDENT_NAME,
        roleKind: 'router',
        enabled: true,
        sortOrder: 0,
        epoch: 2,
        circuitBroken: true,
        createdAt: '2026-12-07T00:01:00Z',
        updatedAt: '2026-12-07T00:01:00Z',
      },
    ]

    view.rerender(
      <ProjectView
        project={sampleProject}
        detail={{ project: sampleProject, members: [], locations: [] }}
        detailLoading={false}
        detailError={null}
        machines={[sampleMachine]}
        sessions={[]}
        currentUserId="user_1"
        origin="https://controller.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        residentAgents={team}
        caseBoard={<section>Case 列表</section>}
        onUpdateProject={vi.fn()}
        onCreateResidentAgent={onCreateResidentAgent}
        onBootstrapResidentTeam={onBootstrapResidentTeam}
        onRolloverResidentAgent={onRolloverResidentAgent}
      />,
    )

    expect(screen.getByText(DEFAULT_PROJECT_RESIDENT_NAME)).toBeTruthy()
    expect(screen.getByText('已熔断')).toBeTruthy()
    expect(screen.getByText(/分身.*已熔断/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `为 ${DEFAULT_PROJECT_RESIDENT_NAME} 开启新对话` }))
    expect(onRolloverResidentAgent).toHaveBeenCalledWith(team[0])
  })

  it('distinguishes an unstarted or paused coordinator from a bound session and preserves the legacy selection', () => {
    const sampleSession: Session = {
      id: 'sess_legacy_1',
      projectId: 'proj_1',
      machineId: 'machine_1',
      harnessId: 'codex',
      cwd: '/srv/app',
      title: '普通研发对话',
      status: 'idle',
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const rootAgent: ResidentAgent = {
      id: 'agt_root',
      scope: 'project',
      projectId: 'proj_1',
      ownerId: 'user_1',
      name: DEFAULT_PROJECT_RESIDENT_NAME,
      roleKind: 'router',
      enabled: true,
      sortOrder: 0,
      epoch: 3,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const legacyProject = { ...sampleProject, superAgentSessionId: sampleSession.id }
    const settings = (residentAgents: ResidentAgent[]) => (
      <ProjectView
        project={legacyProject}
        detail={{ project: legacyProject, members: [], locations: [] }}
        detailLoading={false}
        detailError={null}
        machines={[sampleMachine]}
        sessions={[sampleSession]}
        currentUserId="user_1"
        origin="https://controller.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={vi.fn().mockResolvedValue(undefined)}
        residentAgents={residentAgents}
      />
    )

    const view = render(settings([rootAgent]))
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    expect(screen.queryByRole('button', { name: /项目总控会话/ })).toBeNull()
    expect(screen.getByText(/分身.*尚未启动/)).toBeTruthy()
    expect(screen.queryByText(/按需启动独立总控/)).toBeNull()
    const started = { ...rootAgent, activeSessionId: 'sess_resident' }
    view.rerender(settings([{ ...started, enabled: false }]))
    expect(screen.getByText(/分身.*已暂停/)).toBeTruthy()
    view.rerender(settings([started]))
    expect(screen.getByText(`分身「${DEFAULT_PROJECT_RESIDENT_NAME}」担任项目总控。`)).toBeTruthy()

    // A specialist should leave the independently configured coordinator in place.
    view.rerender(settings([{ ...started, roleKind: 'specialist' }]))
    fireEvent.click(screen.getByRole('button', { name: /项目总控会话.*普通研发对话/ }))
    fireEvent.click(screen.getByRole('option', { name: '按需启动独立总控' }))
    expect(screen.getByText(/无需预建会话/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /项目总控会话.*按需启动独立总控/ }))
    fireEvent.click(screen.getByRole('option', { name: /普通研发对话/ }))
    expect(screen.queryByText(/无需预建会话/)).toBeNull()
    expect((screen.getByRole('button', { name: '保存默认设置' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('bootstrapProjectResidentTeam clean foreground resident preset', () => {
  it('creates one clean foreground resident without legacy duty mode and is idempotent on retry', async () => {
    const storedAgents: ResidentAgent[] = []
    let seq = 0

    const mockApi = {
      listResidentAgents: vi.fn(async () => ({ agents: [...storedAgents] })),
      createResidentAgent: vi.fn(async (input: CreateResidentAgentInput) => {
        const agent: ResidentAgent = {
          id: `agt_${++seq}`,
          scope: input.scope,
          projectId: input.projectId,
          ownerId: 'user_1',
          name: input.name,
          description: input.description,
          roleKind: input.roleKind,
          instructions: input.instructions,
          enabled: input.enabled ?? true,
          sortOrder: input.sortOrder ?? 0,
          defaultWorktree: input.defaultWorktree,
          epoch: 1,
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        }
        storedAgents.push(agent)
        return { agent }
      }),
    }

    const first = await bootstrapProjectResidentTeam(mockApi, { id: 'proj_1' })
    expect(first.createdAgents).toBe(1)
    expect(storedAgents).toHaveLength(1)
    expect(storedAgents[0].name).toBe(DEFAULT_PROJECT_RESIDENT_NAME)
    expect(storedAgents[0].roleKind).toBe('router')

    const second = await bootstrapProjectResidentTeam(mockApi, { id: 'proj_1' })
    expect(second.createdAgents).toBe(0)
    expect(storedAgents).toHaveLength(1)

    storedAgents[0].name = '项目常驻助手'
    const existing = await bootstrapProjectResidentTeam(mockApi, { id: 'proj_1' })
    expect(existing.createdAgents).toBe(0)
    expect(storedAgents).toHaveLength(1)
    expect(storedAgents[0].name).toBe('项目常驻助手')
  })
})
