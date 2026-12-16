import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { CaseHandoffInlineCard, CaseHandoffModal, sessionNeedsCaseRefresh } from './case-handoff-modal'
import { formatCaseEvent } from './domains/automation/case-event-format'
import { publishKernelHintBatch } from './kernel-hints'
import { useCaseTreeSync, useShellProjectData } from './shell/use-shell-auth-and-data'
import { Conversation } from './conversation'
import type { MessageRoute } from './message-contract'
import { deliveryTargetKindLabels, parseEventDelivery, parseEventTrace } from './message-contract'
import { MessagesRoutesView } from './messages-routes-view'
import { MessagesTraceDrawer } from './messages-trace-drawer'
import { ToastProvider } from './toast'
import type { Case, Machine, Project, ResidentAgent, Session, SessionEvent, Workspace } from './types'
import { CaseWarRoom } from './case-detail-modal'
import { parseCaseCard } from './kernel-contract'
import { dependencyWaves } from './case-tree'
import { WorkspaceRail } from './workspace-rail'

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
  id: 'm1',
  ownerId: 'u1',
  name: '构建机 A',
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
  ],
  lastSeen: '2026-12-10T10:00:00Z',
  online: true,
  revoked: false,
}

const sampleProject: Project = {
  id: 'proj_1',
  name: '核心平台',
  ownerId: 'u1',
  createdAt: '2026-12-10T00:00:00Z',
  updatedAt: '2026-12-10T00:00:00Z',
  myRole: 'owner',
}

describe('WorkspaceRail duty alert badges & case attempt filtering', () => {
  it('shows 已熔断 and 待确认 tags on resident agents and keeps even selected worker sessions out of loose chats', () => {
    const brokenAgent: ResidentAgent = {
      id: 'agt_broken',
      scope: 'project',
      projectId: 'proj_1',
      ownerId: 'u1',
      name: '故障值班',
      roleKind: 'healer',
      enabled: true,
      sortOrder: 0,
      epoch: 1,
      circuitBroken: true,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    }
    const normalSession: Session = {
      id: 'sess_normal',
      projectId: 'proj_1',
      machineId: 'm1',
      harnessId: 'codex',
      cwd: '/srv/app',
      title: '日常需求对话',
      status: 'idle',
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T01:00:00Z',
    }
    const attemptSession: Session = {
      id: 'sess_attempt_1',
      projectId: 'proj_1',
      machineId: 'm1',
      harnessId: 'codex',
      cwd: '/srv/app',
      title: '自动调查员 Attempt #1',
      status: 'running',
      caseId: 'case_1',
      caseAttempt: 1,
      caseRole: 'worker',
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T01:05:00Z',
    }

    const mockRailApi = { hasLegacyCredential: false, origin: 'https://controller.example' } as unknown as PlatformApi
    const view = render(
      <WorkspaceRail
        api={mockRailApi}
        machines={[sampleMachine]}
        projects={[sampleProject]}
        sessions={[normalSession, attemptSession]}
        residentAgents={[brokenAgent]}
        selected={{ kind: 'project', projectId: 'proj_1' }}
        collapsed={false}
        onOpen={vi.fn()}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
        user={{ id: 'u1', email: 'u1@example.test', name: 'Alex' }}
      />,
    )

    expect(screen.getByText('已熔断')).toBeTruthy()
    expect(screen.getByText('日常需求对话')).toBeTruthy()
    expect(screen.queryByText('自动调查员 Attempt #1')).toBeNull()

    view.rerender(
      <WorkspaceRail
        api={mockRailApi}
        machines={[sampleMachine]}
        projects={[sampleProject]}
        sessions={[normalSession, attemptSession]}
        residentAgents={[brokenAgent]}
        selected={{ kind: 'session', sessionId: 'sess_attempt_1' }}
        collapsed={false}
        onOpen={vi.fn()}
        onNewProject={vi.fn()}
        onAcceptInvite={vi.fn()}
        onConnect={vi.fn()}
        onLogout={vi.fn()}
        user={{ id: 'u1', email: 'u1@example.test', name: 'Alex' }}
      />,
    )
    expect(screen.queryByText('自动调查员 Attempt #1')).toBeNull()
  })
})

describe('Conversation handoff to background case & inline tracking card', () => {
  const sampleSession: Session = {
    id: 'sess_conv_1',
    projectId: 'proj_1',
    machineId: 'm1',
    harnessId: 'codex',
    cwd: '/srv/app',
    title: '重构支付对账模块',
    status: 'idle',
    capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
    createdAt: '2026-12-10T09:00:00Z',
    updatedAt: '2026-12-10T09:10:00Z',
  }

  const parent = parseCaseCard({
    id: 'root', title: '发布平台', scope: { scope: 'project', id: 'proj_1' }, status: 'running',
  })
  const milestone: Case = { ...parent, id: 'm', title: '上线', parentCaseId: 'root', nodeId: 'verify',
    protocolNodes: ['implement', 'verify', 'gate'].map((id) => ({ id, kind: 'task' })) }
  const first: Case = { ...parent, id: 'a', title: 'M1', parentCaseId: 'm', status: 'succeeded' }
  const second: Case = { ...first, id: 'b', title: 'M2', dependsOn: ['a'], status: 'waiting_dependencies' }
  const cases = [parent, milestone, second, first]
  const worker: Session = { ...sampleSession, id: 'worker', caseId: 'm', caseRole: 'verify', status: 'running' }

  it('loads personal and project trees and coalesces known case hints to the owning scope', () => {
    vi.useFakeTimers()
    const load = vi.fn()
    const view = renderHook(({ sessions }: { sessions: Session[] }) =>
      useCaseTreeSync([sampleProject], sessions, { proj_1: cases, personal: [] }, load),
    { initialProps: { sessions: [] as Session[] } })
    try {
      expect(load.mock.calls).toEqual([['personal'], ['proj_1']])
      load.mockClear()
      act(() => {
        publishKernelHintBatch({ hints: [{ kind: 'case', id: 'm', seq: 3 }, { kind: 'case', id: 'b', seq: 4 }] })
        vi.advanceTimersByTime(300)
      })
      expect(load.mock.calls).toEqual([['proj_1']])
      view.rerender({ sessions: [worker] })
      expect(load).toHaveBeenCalledTimes(2)
    } finally {
      view.unmount()
      vi.useRealTimers()
    }
  })

  it('nests worker sessions after recursive milestones, attaches worker delegated sub-sessions, and folds only completed roots', () => {
    const open = vi.fn()
    const delegatedChild: Session = {
      ...sampleSession,
      id: 'worker_sub',
      title: '子调研会话',
      parentSessionId: worker.id,
      delegationDepth: 1,
      status: 'running',
    }
    render(<WorkspaceRail api={null} machines={[sampleMachine]} projects={[sampleProject]}
      sessions={[worker, delegatedChild]} selected={{ kind: 'session', sessionId: worker.id }}
      caseTrees={{ proj_1: [...cases, { ...parent, id: 'done', status: 'succeeded', title: '历史记录' },
        { ...parent, id: 'failed', status: 'failed', title: '失败任务' }] }}
      onOpen={open} onNewProject={vi.fn()} onAcceptInvite={vi.fn()} onConnect={vi.fn()} onLogout={vi.fn()} />)
    expect(screen.queryByText('历史记录')).toBeNull()
    expect(screen.getByText('失败任务')).toBeTruthy()
    expect(screen.queryByText(worker.title)).toBeNull()
    // Delegated child of a case worker must not leak into loose regular chats
    expect(screen.queryByText('子调研会话')).toBeNull()
    fireEvent.click(screen.getByLabelText('展开 发布平台'))
    fireEvent.click(screen.getByLabelText('展开 上线'))
    fireEvent.click(screen.getByText('M2'))
    expect(open).toHaveBeenCalledWith({ kind: 'case', caseId: 'b' })
    expect(screen.getByText('等前置')).toBeTruthy()
    fireEvent.click(screen.getByText(/verify · Codex/i))
    expect(open).toHaveBeenCalledWith({ kind: 'session', sessionId: worker.id }, 'tab')
    // Active delegated child auto-expands underneath its owning case worker
    fireEvent.click(screen.getByText('子调研会话'))
    expect(open).toHaveBeenCalledWith({ kind: 'session', sessionId: delegatedChild.id }, 'tab')
    fireEvent.click(screen.getByText('已完成事项 (1)'))
    expect(screen.getByText('历史记录')).toBeTruthy()
  })

  it('links ancestors and workers and orders dependency waves independently of response order', () => {
    const open = vi.fn()
    const chat = vi.fn()
    render(<CaseWarRoom caseId="m" initialCase={milestone} cases={cases} sessions={[worker]}
      onOpenCase={open} onOpenSession={chat} />)
    fireEvent.click(screen.getByText('发布平台'))
    expect(open).toHaveBeenCalledWith('root')
    expect(screen.getByText('verify', { selector: 'li' }).getAttribute('aria-current')).toBe('step')
    expect(screen.getByText('Wave 1').parentElement?.textContent).toContain('M1')
    expect(screen.getByText('Wave 2').parentElement?.textContent).toContain('依赖 M1')
    fireEvent.click(screen.getByRole('button', { name: 'verify' }))
    expect(chat).toHaveBeenCalledWith('worker')
    expect(dependencyWaves([second, { ...first, dependsOn: ['b'] }]).unresolved).toHaveLength(2)
  })

  const plan = { key: 'M1', title: '准备', protocolId: 'build', objective: '准备发布' }
  const children = [plan, { ...plan, key: 'M2', title: '验收', dependsOn: ['M1'], children: [{ ...plan, key: 'S1' }] }]
  const request = { scope: parent.scope, title: '部署', protocolId: 'release', objective: '发布新版', children }
  const proposal: SessionEvent = {
    eventId: 'proposal', type: 'notice', sessionId: sampleSession.id, sequence: 1, createdAt: sampleSession.createdAt,
    data: { kind: 'case_handoff_proposal', status: 'pending', proposalId: 'p', request },
  }
  const chatProps = { session: sampleSession, machine: sampleMachine, events: [proposal], busy: false,
    eventError: null, onAction: vi.fn(), onMachine: vi.fn(), historyReady: true }

  it('submits edited proposal and the entire nested plan, then links the approved case', async () => {
    const approve = vi.fn().mockResolvedValue(parent)
    const open = vi.fn()
    render(<Conversation {...chatProps} proposalActions={{ approve, dismiss: vi.fn() }} onInspectCase={open} />)
    expect(screen.getByText('依赖 M1')).toBeTruthy()
    expect(screen.getByText('S1 · 准备')).toBeTruthy()
    fireEvent.click(screen.getByText('展开微调'))
    fireEvent.change(screen.getByLabelText('提案标题'), { target: { value: '正式部署' } })
    fireEvent.click(screen.getByText('确认启动'))
    expect(approve).toHaveBeenCalledWith({ ...request, title: '正式部署', proposalId: 'p', sessionId: sampleSession.id })
    fireEvent.click(await screen.findByText('事项总览'))
    expect(open).toHaveBeenCalledWith('root')
  })

  it('dismisses proposals and correlates a replayed resolution by ID', async () => {
    const dismiss = vi.fn().mockResolvedValue({})
    const props = { ...chatProps, proposalActions: { approve: vi.fn(), dismiss } }
    const view = render(<Conversation {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await screen.findByText('已取消')
    expect(dismiss).toHaveBeenCalledWith('p')
    view.rerender(<Conversation {...props} events={[proposal,
      { ...proposal, eventId: 'resolved', sequence: 2, data: { kind: 'case_handoff_proposal_resolved', proposalId: 'p', status: 'approved', caseId: 'root' } },
      { ...proposal, eventId: 'other', sequence: 3, data: { kind: 'case_handoff_proposal_resolved', proposalId: 'other', status: 'dismissed' } },
    ]} />)
    expect(screen.getByText('已批准')).toBeTruthy()
    expect(screen.queryByText('确认启动')).toBeNull()
  })

  it('tracks live descendants in chat and identifies the worker owner and friendly branch', () => {
    const view = render(<Conversation {...chatProps} sessionCases={cases} events={[{ ...proposal,
      data: { kind: 'case_handoff', caseId: 'm', children: [{ id: 'a', title: 'M1', status: 'running' }] } }]} />)
    expect(screen.getByText('已完成 1/2')).toBeTruthy()
    expect(screen.getByText('依赖 M1')).toBeTruthy()
    view.rerender(<Conversation {...chatProps} sessionCases={cases} events={[]} session={{ ...worker,
      workspaceId: 'ws_1', cwd: '/tmp/ws_1', workspaceBranch: 'feature/release' }} />)
    expect(screen.getByText('隶属后台事项：上线 · verify 节点')).toBeTruthy()
    expect(screen.getByRole('button', { name: '工作区 feature/release' })).toBeTruthy()
  })

  it('submits CaseHandoffModal with published protocol picker and no hardcoded old duty protocols', async () => {
    const onSubmit = vi.fn().mockResolvedValue({
      id: 'case_99',
      title: '重构支付对账模块',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'queued',
      nodeId: 'implement',
      attempt: 1,
      queueReason: '',
      lastSeq: 1,
      updatedAt: '2026-12-10T09:10:00Z',
      sourceSessionId: 'sess_conv_1',
    } satisfies Case)
    const onClose = vi.fn()

    render(
      <CaseHandoffModal
        session={sampleSession}
        initialObjective="补齐对账单测并通过类型检查"
        protocols={[
          { id: 'code-change/v1', name: '标准代码变更协议', version: 2, attributes: {} },
          { id: 'incident-auto/v1', name: '故障自动排查', version: 1, attributes: {} },
        ]}
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    )

    expect(document.body.textContent).not.toContain('(L1)')
    expect(document.body.textContent).not.toContain('software-change/v1')
    fireEvent.click(screen.getByRole('button', { name: '确认转后台处理' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith({
      scope: { scope: 'project', id: 'proj_1' },
      protocolId: 'code-change/v1',
      title: '重构支付对账模块',
      objective: '补齐对账单测并通过类型检查',
      sessionId: 'sess_conv_1',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('loads project workspaces when session.workspaceId is empty, enforces requiresWorkspace, and allows optional workspace selection', async () => {
    const projectWorkspaces: Workspace[] = [
      {
        id: 'ws_default',
        projectId: 'proj_1',
        machineId: 'm1',
        name: '主仓库工作区',
        kind: 'main',
        path: '/srv/proj_1/main',
        branchName: 'main',
        isDefault: true,
        status: 'ready',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
      {
        id: 'ws_feat',
        projectId: 'proj_1',
        machineId: 'm1',
        name: '重构分支工作区',
        kind: 'branch',
        path: '/srv/proj_1/feat',
        branchName: 'feat/reconcile',
        status: 'ready',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T01:00:00Z',
      },
    ]
    const onLoadWorkspaces = vi.fn().mockResolvedValue([
      { ...projectWorkspaces[0], id: 'building', status: 'provisioning' },
      { ...projectWorkspaces[0], id: 'broken', status: 'error' },
      { ...projectWorkspaces[0], id: 'stale', needsRebuild: true },
      ...projectWorkspaces,
    ])
    const onSubmit = vi.fn().mockResolvedValue({
      id: 'case_ws_1',
      title: '重构支付对账模块',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'queued',
      nodeId: 'implement',
      attempt: 1,
      queueReason: '',
      lastSeq: 1,
      updatedAt: '2026-12-10T09:10:00Z',
    } satisfies Case)
    const onClose = vi.fn()

    render(
      <CaseHandoffModal
        session={sampleSession}
        initialObjective="按方案补齐对账代码"
        protocols={[
          {
            id: 'code-change/v1',
            name: '标准代码变更协议',
            version: 2,
            attributes: { autonomy: 'L1', requiresWorkspace: true },
          },
          {
            id: 'investigate/v1',
            name: '只读调查协议',
            version: 1,
            attributes: { autonomy: 'L0', requiresWorkspace: false },
          },
        ]}
        onLoadWorkspaces={onLoadWorkspaces}
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    )

    await waitFor(() => expect(onLoadWorkspaces).toHaveBeenCalledWith('proj_1', expect.any(AbortSignal)))
    expect(await screen.findByText('该协议需要绑定项目工作区才能执行。')).toBeTruthy()

    // Submit with requiresWorkspace=true auto-selects default workspace and forwards workspaceId
    fireEvent.click(screen.getByRole('button', { name: '确认转后台处理' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith({
      scope: { scope: 'project', id: 'proj_1' },
      protocolId: 'code-change/v1',
      title: '重构支付对账模块',
      objective: '按方案补齐对账代码',
      sessionId: 'sess_conv_1',
      workspaceId: 'ws_default',
    })
  })

  it('blocks handoff submission when requiresWorkspace protocol has no available project workspaces', async () => {
    const onSubmit = vi.fn()
    render(
      <CaseHandoffModal
        session={sampleSession}
        initialObjective="需要工作区的改动"
        protocols={[
          {
            id: 'code-change/v1',
            name: '标准代码变更协议',
            version: 2,
            attributes: { requiresWorkspace: true },
          },
        ]}
        workspaces={[]}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText(/该项目尚未创建可用工作区/)).toBeTruthy()
    const submitBtn = screen.getByRole('button', { name: '确认转后台处理' }) as HTMLButtonElement
    expect(submitBtn.disabled).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('inherits existing session.workspaceId without reloading workspaces and preserves up to 4000 chars of initialObjective', async () => {
    const onLoadWorkspaces = vi.fn()
    const onSubmit = vi.fn().mockResolvedValue({
      id: 'case_long_1',
      title: '完整方案交接',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'queued',
      nodeId: 'plan',
      attempt: 1,
      queueReason: '',
      lastSeq: 1,
      updatedAt: '2026-12-10T09:10:00Z',
    } satisfies Case)
    const longPlan = '步骤详情：' + 'A'.repeat(2400)
    const boundSession: Session = {
      ...sampleSession,
      workspaceId: 'ws_bound_1',
      workspaceName: '核心主工作区',
      workspaceBranch: 'main',
    }

    render(
      <CaseHandoffModal
        session={boundSession}
        initialObjective={longPlan}
        protocols={[{ id: 'investigate/v1', name: '只读调查协议', version: 1, attributes: {} }]}
        onLoadWorkspaces={onLoadWorkspaces}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    )

    expect(onLoadWorkspaces).not.toHaveBeenCalled()
    expect(screen.getByText('核心主工作区')).toBeTruthy()
    const objectiveField = screen.getByLabelText(/交付目标/) as HTMLTextAreaElement
    expect(objectiveField.value).toBe(longPlan)
    expect(objectiveField.value.length).toBeGreaterThan(2000)

    fireEvent.click(screen.getByRole('button', { name: '确认转后台处理' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        objective: longPlan,
        workspaceId: 'ws_bound_1',
      }),
    )
  })

  it('truncates initialObjective above 4000 chars and shows friendly empty-protocol CTA to open automation workbench', () => {
    const onOpenAutomation = vi.fn()
    const onClose = vi.fn()
    const overLimit = 'B'.repeat(4200)

    render(
      <CaseHandoffModal
        session={sampleSession}
        initialObjective={overLimit}
        protocols={[]}
        onOpenAutomation={onOpenAutomation}
        onSubmit={vi.fn()}
        onClose={onClose}
      />,
    )

    const objectiveField = screen.getByLabelText(/交付目标/) as HTMLTextAreaElement
    expect(objectiveField.value).toBe(`${'B'.repeat(4000)}…`)

    const goBtn = screen.getByRole('button', { name: '前往自动化工作台创建' })
    fireEvent.click(goBtn)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpenAutomation).toHaveBeenCalledWith({ scope: 'project', id: 'proj_1' })
  })

  it('allows optional workspace selection for non-workspace protocols and displays path hint when onOpenAutomation is omitted', async () => {
    const projectWorkspaces: Workspace[] = [
      {
        id: 'ws_opt_1',
        projectId: 'proj_1',
        machineId: 'm1',
        name: '可选工作区 A',
        kind: 'main',
        path: '/srv/proj_1/a',
        status: 'ready',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
    ]
    const onSubmit = vi.fn().mockResolvedValue({
      id: 'case_opt_1',
      title: '重构支付对账模块',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'queued',
      nodeId: 'investigate',
      attempt: 1,
      queueReason: '',
      lastSeq: 1,
      updatedAt: '2026-12-10T09:10:00Z',
    } satisfies Case)

    const view = render(
      <CaseHandoffModal
        session={sampleSession}
        initialObjective="只读诊断任务"
        protocols={[
          {
            id: 'investigate/v1',
            name: '只读调查协议',
            version: 1,
            attributes: { autonomy: 'L0', requiresWorkspace: false },
          },
        ]}
        workspaces={projectWorkspaces}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText('目标工作区（选填）')).toBeTruthy()
    fireEvent.click(screen.getByRole('combobox', { name: '目标工作区' }))
    fireEvent.click(await screen.findByRole('option', { name: '可选工作区 A' }))
    fireEvent.click(screen.getByRole('button', { name: '确认转后台处理' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith({
      scope: { scope: 'project', id: 'proj_1' },
      protocolId: 'investigate/v1',
      title: '重构支付对账模块',
      objective: '只读诊断任务',
      sessionId: 'sess_conv_1',
      workspaceId: 'ws_opt_1',
    })
    view.unmount()

    render(
      <CaseHandoffModal
        session={sampleSession}
        initialObjective="无协议提示测试"
        protocols={[]}
        onSubmit={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    expect(screen.getByText(/配置 → 自动化配置/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '前往自动化工作台创建' })).toBeNull()
  })

  it('renders inline case_handoff card with live status and quick actions in Conversation', async () => {
    const onHandoffCase = vi.fn()
    const onInspectCase = vi.fn()
    const onTakeoverCase = vi.fn().mockResolvedValue(undefined)

    const liveCase: Case = {
      id: 'case_99',
      title: '重构支付对账模块',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'running',
      nodeId: 'verify',
      attempt: 1,
      queueReason: 'no_capacity',
      lastSeq: 4,
      updatedAt: '2026-12-10T09:12:00Z',
      sourceSessionId: 'sess_conv_1',
    }

    const events: SessionEvent[] = [
      {
        eventId: 'ev_1',
        sessionId: 'sess_conv_1',
        sequence: 1,
        type: 'assistant_message',
        text: '我可以帮你把这个重构任务放到后台继续完成。',
        createdAt: '2026-12-10T09:05:00Z',
      },
      {
        eventId: 'ev_2',
        sessionId: 'sess_conv_1',
        sequence: 2,
        type: 'notice',
        text: '已转为后台事项处理',
        data: {
          kind: 'case_handoff',
          caseId: 'case_99',
          title: '重构支付对账模块',
          status: 'queued',
          nodeId: 'implement',
        },
        createdAt: '2026-12-10T09:10:00Z',
      },
    ]

    render(
      <ToastProvider>
        <Conversation
          session={sampleSession}
          machine={sampleMachine}
          events={events}
          historyReady={true}
          eventError={null}
          busy={false}
          draft=""
          onDraftChange={vi.fn()}
          onAction={vi.fn().mockResolvedValue(true)}
          onMachine={vi.fn()}
          onHandoffCase={onHandoffCase}
          sessionCases={[liveCase]}
          onInspectCase={onInspectCase}
          onTakeoverCase={onTakeoverCase}
        />
      </ToastProvider>,
    )

    const handoffButtons = screen.getAllByRole('button', { name: '转后台处理' })
    expect(handoffButtons.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(handoffButtons[0])
    expect(onHandoffCase).toHaveBeenCalled()

    expect(screen.getByText('执行中')).toBeTruthy()
    expect(screen.getByText('verify')).toBeTruthy()
    expect(screen.getByText('暂无空闲执行容量')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '事项总览' }))
    expect(onInspectCase).toHaveBeenCalledWith('case_99', liveCase)

    fireEvent.click(screen.getByRole('button', { name: '人工接管' }))
    await waitFor(() => expect(onTakeoverCase).toHaveBeenCalledWith('case_99'))
  })
})

describe('MessagesRoutesView managed read-only route badge & guard', () => {
  it('shows 职责自动托管 badge and disables edit/delete actions on managed routes', () => {
    const managedRoute: MessageRoute = {
      id: 'rt_managed_1',
      scope: 'project',
      projectId: 'proj_1',
      ownerId: 'u1',
      name: '自动值班 · 项目故障第一时间诊断',
      description: '自动托管生成',
      deliveryClass: 'notification',
      enabled: true,
      policy: { cooldownSeconds: 0 },
      version: 1,
      managedByAgentId: 'agt_1',
      managedModeVersion: 1,
      sources: [],
      targets: [],
      createdAt: '2026-12-10T09:00:00Z',
      updatedAt: '2026-12-10T09:00:00Z',
    }
    const ownerAgent: ResidentAgent = {
      id: 'agt_1',
      scope: 'project',
      projectId: 'proj_1',
      ownerId: 'u1',
      name: '项目故障第一时间诊断',
      roleKind: 'healer',
      enabled: true,
      sortOrder: 0,
      epoch: 1,
      createdAt: '2026-12-10T09:00:00Z',
      updatedAt: '2026-12-10T09:00:00Z',
    }
    const mockApi = {
      currentUser: { id: 'u1', email: 'u1@example.test', name: 'Alex' },
      updateMessageRoute: vi.fn(),
      deleteMessageRoute: vi.fn(),
      createMessageRoute: vi.fn(),
    } as unknown as PlatformApi

    // 1. Overview list view shows badge
    const view = render(
      <ToastProvider>
        <MessagesRoutesView
          api={mockApi}
          routes={[managedRoute]}
          sources={[]}
          channels={[]}
          scripts={[]}
          projects={[sampleProject]}
          sessions={[]}
          tables={[]}
          machines={[sampleMachine]}
          residentAgents={[ownerAgent]}
          devices={[]}
          loading={false}
          loadError={null}
          onRefresh={vi.fn()}
          onSelectRoute={vi.fn()}
          onSelectSource={vi.fn()}
          onSelectChannel={vi.fn()}
          onRoutesMutated={vi.fn()}
        />
      </ToastProvider>,
    )

    expect(screen.getByText('职责自动托管')).toBeTruthy()

    // 2. Detail view disables switch, save, and delete buttons
    view.rerender(
      <ToastProvider>
        <MessagesRoutesView
          api={mockApi}
          routeId="rt_managed_1"
          routes={[managedRoute]}
          sources={[]}
          channels={[]}
          scripts={[]}
          projects={[sampleProject]}
          sessions={[]}
          tables={[]}
          machines={[sampleMachine]}
          residentAgents={[ownerAgent]}
          devices={[]}
          loading={false}
          loadError={null}
          onRefresh={vi.fn()}
          onSelectRoute={vi.fn()}
          onSelectSource={vi.fn()}
          onSelectChannel={vi.fn()}
          onRoutesMutated={vi.fn()}
        />
      </ToastProvider>,
    )

    expect(screen.getAllByText('职责自动托管').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/自动托管路由为只读/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '保存路由' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /删除路由/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Event trace case delivery parsing & session inline case auto-refresh predicate', () => {
  it('parses event deliveries and event traces with targetKind="case" and renders in MessagesTraceDrawer', async () => {
    const rawDelivery = {
      id: 'del_case_1',
      eventId: 'ev_feishu_1',
      subscriptionId: '',
      targetKind: 'case',
      targetId: 'case_99',
      targetName: '重构支付对账模块',
      status: 'succeeded',
      attempts: 1,
      createdAt: '2026-12-10T10:00:00Z',
    }
    const parsedDelivery = parseEventDelivery(rawDelivery)
    expect(parsedDelivery.targetKind).toBe('case')
    expect(parsedDelivery.targetId).toBe('case_99')
    expect(deliveryTargetKindLabels.case).toBe('事项')

    const trace = parseEventTrace({
      rootEventId: 'ev_feishu_1',
      events: [
        {
          id: 'ev_feishu_1',
          sourceId: 'src_feishu',
          summary: '飞书回复补充线索',
          payload: {},
          hopCount: 0,
          circuitBroken: false,
          createdAt: '2026-12-10T10:00:00Z',
        },
      ],
      deliveries: [rawDelivery],
      interactions: [],
      sends: [],
    })
    expect(trace.deliveries).toHaveLength(1)
    expect(trace.deliveries[0].targetKind).toBe('case')

    const mockApi = {
      getMessageEventTrace: vi.fn().mockResolvedValue(trace),
    } as unknown as PlatformApi

    render(
      <MessagesTraceDrawer
        api={mockApi}
        eventId="ev_feishu_1"
        eventSummary="飞书回复补充线索"
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('重构支付对账模块')).toBeTruthy()
    expect(screen.getByText('事项')).toBeTruthy()
  })

  it('loads a linked case directly even when it is outside the first list page', async () => {
    const linked = { id: 'case_101', sourceSessionId: 'sess_1', status: 'failed' }
    const api = {
      accountVerified: true,
      projects: async () => [],
      listResidentAgents: async () => ({ agents: [] }),
      listCases: vi.fn(),
      getCase: vi.fn(async () => ({ case: linked })),
    } as unknown as PlatformApi
    const identityAbortRef = { current: new AbortController() }
    const { result } = renderHook(() => useShellProjectData({
      api, identityAbortRef, authPhase: 'authenticated', identityKey: 'user', accountLocked: false,
      activeUser: null, isSiteAdmin: false, publicShareToken: null, section: 'workspace',
      devicesVisited: false, toast: { error: vi.fn() },
    }))
    await act(async () => result.current.loadSessionCases('sess_1', 'proj_1', ['case_101']))
    expect(api.getCase).toHaveBeenCalledWith('case_101', identityAbortRef.current.signal)
    expect(api.listCases).not.toHaveBeenCalled()
    expect(result.current.sessionCasesBySession.sess_1).toEqual([linked])
  })

  it('requests refresh while any linked case is non-terminal or newly handed off, and stops once all are terminal', () => {
    const handoffEvent: SessionEvent = {
      eventId: 'ev_h1',
      sessionId: 'sess_1',
      sequence: 5,
      type: 'notice',
      text: '已转为后台事项',
      data: { kind: 'case_handoff', caseId: 'case_1', title: '任务 1', status: 'queued', nodeId: 'implement' },
      createdAt: '2026-12-10T10:00:00Z',
    }
    const baseCase: Case = {
      id: 'case_1',
      title: '任务 1',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'running',
      nodeId: 'implement',
      attempt: 1,
      queueReason: '',
      lastSeq: 2,
      updatedAt: '2026-12-10T10:00:00Z',
      sourceSessionId: 'sess_1',
    }

    expect(sessionNeedsCaseRefresh([], undefined)).toBe(false)
    expect(sessionNeedsCaseRefresh([], [])).toBe(false)
    expect(sessionNeedsCaseRefresh([handoffEvent], undefined)).toBe(true)

    expect(sessionNeedsCaseRefresh([handoffEvent], [{ ...baseCase, status: 'running' }])).toBe(true)
    expect(sessionNeedsCaseRefresh([handoffEvent], [{ ...baseCase, status: 'blocked' }])).toBe(true)
    expect(sessionNeedsCaseRefresh([handoffEvent], [{ ...baseCase, status: 'waiting_human' }])).toBe(true)

    expect(sessionNeedsCaseRefresh([handoffEvent], [{ ...baseCase, status: 'succeeded' }])).toBe(false)
    expect(sessionNeedsCaseRefresh([handoffEvent], [{ ...baseCase, status: 'failed' }])).toBe(false)
    expect(sessionNeedsCaseRefresh([handoffEvent], [{ ...baseCase, status: 'canceled' }])).toBe(false)

    const secondEvent: SessionEvent = {
      ...handoffEvent,
      eventId: 'ev_h2',
      sequence: 9,
      data: { kind: 'case_handoff', caseId: 'case_2', title: '任务 2', status: 'queued', nodeId: 'implement' },
    }
    expect(sessionNeedsCaseRefresh([handoffEvent, secondEvent], [{ ...baseCase, status: 'succeeded' }])).toBe(true)
  })
})

describe('Case merge-back UI on CaseWarRoom, CaseHandoffInlineCard & case.merged_back formatting', () => {
  it('parses mergedBackCommit/mergedBackBranch in parseCaseCard and formats case.merged_back as a trusted fact', () => {
    const parsed = parseCaseCard({
      id: 'case_mb_1',
      title: '完成网关重构',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'succeeded',
      nodeId: 'accept',
      attempt: 1,
      queueReason: '',
      lastSeq: 12,
      updatedAt: '2026-12-14T06:00:00Z',
      candidateCommit: '1234567890abcdef',
      integrationBranch: 'aib/case-case_mb_1',
      mergedBackCommit: 'abcdef1234567890',
      mergedBackBranch: 'main',
    })
    expect(parsed.mergedBackCommit).toBe('abcdef1234567890')
    expect(parsed.mergedBackBranch).toBe('main')
    expect(parsed.candidateCommit).toBe('1234567890abcdef')
    expect(parsed.integrationBranch).toBe('aib/case-case_mb_1')

    const formatted = formatCaseEvent({
      caseId: 'case_mb_1',
      seq: 12,
      attempt: 1,
      type: 'case.merged_back',
      idempotencyKey: 'k12',
      payloadHash: '0'.repeat(64),
      actor: { kind: 'user', id: 'u1' },
      payload: {
        targetBranch: 'main',
        headCommit: 'abcdef1234567890',
      },
      recordedAt: '2026-12-14T06:00:00Z',
    })
    expect(formatted.category).toBe('fact')
    expect(formatted.badgeLabel).toBe('平台事实')
    expect(formatted.title).toBe('已合回目标工作区')
    expect(formatted.detailLines).toEqual(['目标分支 main · 提交 abcdef1234'])
  })

  it('shows merge-back button on root succeeded code Case in CaseWarRoom, handles success & MERGE_CONFLICT, and hides button once merged', async () => {
    const rootCase: Case = {
      id: 'case_root_code',
      title: '实现工作区合回',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'succeeded',
      nodeId: 'done',
      attempt: 1,
      queueReason: '',
      lastSeq: 8,
      updatedAt: '2026-12-14T06:10:00Z',
      sourceSessionId: 'sess_src_1',
    }
    const onLoadDetail = vi.fn().mockResolvedValue({
      case: rootCase,
      protocolId: 'code-change/v1',
      protocolHash: 'a'.repeat(64),
      configVersion: 1,
      children: [],
      dependsOn: [],
      integrationBranch: 'aib/case-case_root_code',
      candidateCommit: 'deadbeef12345678',
    })
    const onLoadEvents = vi.fn().mockResolvedValue({ items: [], nextAfterSeq: 0 })
    const onOpenSession = vi.fn()
    const onMergeBackConflict = vi.fn().mockRejectedValue(
      new ApiError('合回时检测到代码冲突', 409, 'MERGE_CONFLICT', {
        conflictFiles: ['src/app.ts', 'src/case-detail-modal.tsx'],
      }),
    )

    const conflictView = render(
      <CaseWarRoom
        caseId={rootCase.id}
        initialCase={rootCase}
        cases={[rootCase]}
        sessions={[]}
        canDecide={true}
        onOpenCase={vi.fn()}
        onOpenSession={onOpenSession}
        onLoadDetail={onLoadDetail}
        onLoadEvents={onLoadEvents}
        onMergeBack={onMergeBackConflict}
      />,
    )

    const mergeBtn = await screen.findByRole('button', { name: '合回工作区' })
    fireEvent.click(mergeBtn)
    await waitFor(() => expect(onMergeBackConflict).toHaveBeenCalledWith('case_root_code'))
    expect(await screen.findByText(/合回时检测到代码冲突/)).toBeTruthy()
    expect(screen.getByText('src/app.ts、src/case-detail-modal.tsx')).toBeTruthy()

    const openSourceFromNotice = screen.getByRole('button', { name: '打开来源对话' })
    fireEvent.click(openSourceFromNotice)
    expect(onOpenSession).toHaveBeenCalledWith('sess_src_1')
    conflictView.unmount()

    // Success flow: reloads detail and displays success notice + quiet merged-back chip
    const onMergeBackOk = vi.fn().mockResolvedValue({
      merged: true,
      caseId: rootCase.id,
      targetBranch: 'main',
      headCommit: 'abcdef1234567890',
      strategy: 'ff',
    })
    onLoadDetail.mockClear()
    const okView = render(
      <CaseWarRoom
        caseId={rootCase.id}
        initialCase={rootCase}
        cases={[rootCase]}
        sessions={[]}
        canDecide={true}
        onOpenCase={vi.fn()}
        onOpenSession={onOpenSession}
        onLoadDetail={onLoadDetail}
        onLoadEvents={onLoadEvents}
        onMergeBack={onMergeBackOk}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '合回工作区' }))
    await waitFor(() => expect(onMergeBackOk).toHaveBeenCalledWith('case_root_code'))
    expect(await screen.findByText('已合回至 main（abcdef1234）')).toBeTruthy()
    expect(screen.getByText('abcdef1234')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '合回工作区' })).toBeNull()
    await waitFor(() => expect(onLoadDetail).toHaveBeenCalledTimes(2))
    okView.unmount()

    // Already merged via case.merged_back event: shows chip, no merge button
    render(
      <CaseWarRoom
        caseId={rootCase.id}
        initialCase={{ ...rootCase, mergedBackCommit: '9988776655443322', mergedBackBranch: 'main' }}
        cases={[{ ...rootCase, mergedBackCommit: '9988776655443322', mergedBackBranch: 'main' }]}
        sessions={[]}
        canDecide={true}
        onOpenCase={vi.fn()}
        onMergeBack={vi.fn()}
      />,
    )
    expect(screen.getByText('9988776655')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '合回工作区' })).toBeNull()
  })

  it('supports merge-back button, merged-back status, and conflict error notice in CaseHandoffInlineCard', async () => {
    const succeededCodeCase: Case = {
      id: 'case_inline_1',
      title: '补齐合回入口',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'succeeded',
      nodeId: 'accept',
      attempt: 1,
      queueReason: '',
      lastSeq: 6,
      updatedAt: '2026-12-14T06:20:00Z',
      candidateCommit: 'deadbeef9988',
      integrationBranch: 'aib/case-case_inline_1',
    }
    const onMergeBackErr = vi.fn().mockRejectedValue(
      new ApiError('目标工作区存在未提交改动', 409, 'ORIGIN_DIRTY'),
    )
    const errView = render(
      <CaseHandoffInlineCard
        data={{ kind: 'case_handoff', caseId: succeededCodeCase.id, title: succeededCodeCase.title }}
        liveCase={succeededCodeCase}
        onMergeBackCase={onMergeBackErr}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '合回工作区' }))
    await waitFor(() => expect(onMergeBackErr).toHaveBeenCalledWith('case_inline_1'))
    const alert = await screen.findByRole('alert')
    expect(alert.className).toContain('notice-warning')
    expect(alert.textContent).toContain('目标工作区存在未提交改动')
    errView.unmount()

    const onMergeBackOk = vi.fn().mockResolvedValue({
      merged: true,
      caseId: succeededCodeCase.id,
      targetBranch: 'main',
      headCommit: 'fedcba9876543210',
    })
    const okView = render(
      <CaseHandoffInlineCard
        data={{ kind: 'case_handoff', caseId: succeededCodeCase.id, title: succeededCodeCase.title }}
        liveCase={succeededCodeCase}
        onMergeBackCase={onMergeBackOk}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '合回工作区' }))
    await waitFor(() => expect(onMergeBackOk).toHaveBeenCalledWith('case_inline_1'))
    expect(await screen.findByText('fedcba9876')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '合回工作区' })).toBeNull()
    okView.unmount()

    // Already merged case shows subtle 已合回 <shortSha> without button
    render(
      <CaseHandoffInlineCard
        data={{ kind: 'case_handoff', caseId: succeededCodeCase.id, title: succeededCodeCase.title }}
        liveCase={{ ...succeededCodeCase, mergedBackCommit: '1122334455667788', mergedBackBranch: 'main' }}
        onMergeBackCase={vi.fn()}
      />,
    )
    expect(screen.getByText('1122334455')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '合回工作区' })).toBeNull()
  })
})
