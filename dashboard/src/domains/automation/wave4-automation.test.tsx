import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import { CaseDetailModal } from '@/case-detail-modal'
import { publishKernelHintBatch } from '@/kernel-hints'
import type {
  Case,
  CaseDetailResponse,
  CaseEventsResponse,
  CaseInboxEntry,
} from '@/kernel-contract'
import { ToastProvider } from '@/toast'
import type { Machine, Project, ProjectDetail } from '@/types'
import { ProjectView } from '@/project-view'
import { routeTargetKinds } from '@/message-contract'
import { AutomationWorkbench } from './AutomationWorkbench'
import { MachineCaseLabelsSection } from './MachineCaseLabelsSection'
import { PersonalDelegationPanel } from './PersonalDelegationPanel'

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

describe('Wave 4 CaseDetailModal: child tree, Fact vs Claim timeline, DecisionPacket 409 conflict & WS hints', () => {
  const parentCase: Case = {
    id: 'case_parent',
    title: '重构任务调度器',
    scope: { scope: 'project', id: 'proj_1' },
    status: 'waiting_human',
    nodeId: 'review',
    attempt: 2,
    queueReason: '',
    lastSeq: 9,
    updatedAt: '2026-12-12T04:00:00Z',
  }
  const childCase: Case = {
    id: 'case_child_1',
    title: '拆分子模块 A',
    scope: { scope: 'project', id: 'proj_1' },
    status: 'succeeded',
    nodeId: 'accept',
    attempt: 1,
    queueReason: '',
    parentCaseId: 'case_parent',
    lastSeq: 5,
    updatedAt: '2026-12-12T03:50:00Z',
  }

  const parentDetail: CaseDetailResponse = {
    case: parentCase,
    protocolId: 'supervisor-refactor/v1',
    protocolHash: 'a'.repeat(64),
    configVersion: 4,
    children: [childCase],
    dependsOn: ['case_dep_0'],
    integrationBranch: 'aib/case-case_parent',
    candidateCommit: 'deadbeef1234',
    decisionPacket: {
      id: 'case_parent:8',
      caseId: 'case_parent',
      attempt: 2,
      nodeId: 'review',
      expectedSeq: 8,
      reason: '批准已验收的集成分支？',
      facts: [{ seq: 7, kind: 'git_diff', label: '受保护路径未改动', value: true }],
      options: [
        { id: 'approve', label: '批准确认', description: '确认验收结果并完成本轮集成' },
        { id: 'reject', label: '拒绝', description: '取消本轮集成' },
      ],
      status: 'pending',
    },
  }

  const parentEvents: CaseEventsResponse = {
    items: [
      {
        caseId: 'case_parent',
        seq: 6,
        attempt: 2,
        type: 'case.claim_recorded',
        idempotencyKey: 'k6',
        payloadHash: '0'.repeat(64),
        actor: { kind: 'session', id: 'sess_1' },
        payload: {
          summary: '所有子任务均已合流并完成自检',
          candidateCommit: 'deadbeef1234',
          findings: [{ path: 'src/scheduler.ts', line: 42, message: '补充边界校验' }],
        },
        recordedAt: '2026-12-12T03:55:00Z',
      },
      {
        caseId: 'case_parent',
        seq: 7,
        attempt: 2,
        type: 'case.fact_recorded',
        idempotencyKey: 'k7',
        payloadHash: '1'.repeat(64),
        actor: { kind: 'node', id: 'm1' },
        payload: {
          kind: 'git_diff',
          nodeId: 'verify',
          values: {
            baseCommit: '00001111',
            headCommit: 'deadbeef1234',
            changedPaths: ['src/scheduler.ts'],
            clean: true,
            judgePathsUnchanged: true,
          },
        },
        recordedAt: '2026-12-12T03:58:00Z',
      },
    ],
    nextAfterSeq: 7,
  }

  it('renders parent/child tree, integration branch & candidate commit without PR binding, Fact vs Claim filters, refreshes on 409 DECISION_ALREADY_RECORDED without auto-resubmitting, and reloads on WS case hint', async () => {
    const onLoadDetail = vi.fn().mockImplementation(async (id: string): Promise<CaseDetailResponse> => {
      if (id === 'case_child_1') {
        return {
          case: childCase,
          protocolId: 'code-change/v1',
          protocolHash: 'b'.repeat(64),
          configVersion: 4,
          children: [],
          dependsOn: [],
        }
      }
      return parentDetail
    })
    const onLoadEvents = vi.fn().mockResolvedValue(parentEvents)
    const onDecide = vi.fn().mockRejectedValue(
      new ApiError('Decision already recorded', 409, 'DECISION_ALREADY_RECORDED'),
    )

    render(
      <CaseDetailModal
        caseId="case_parent"
        initialCase={parentCase}
        onLoadDetail={onLoadDetail}
        onLoadEvents={onLoadEvents}
        onDecide={onDecide}
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('批准已验收的集成分支？')).toBeTruthy()
    expect(screen.getByText('aib/case-case_parent')).toBeTruthy()
    expect(screen.getByText('候选提交 deadbeef12')).toBeTruthy()
    expect(screen.queryByText(/合并请求/)).toBeNull()
    expect(screen.getByText('拆分子模块 A')).toBeTruthy()
    expect(screen.getByText('case_dep_0')).toBeTruthy()
    expect(screen.getByText('所有子任务均已合流并完成自检')).toBeTruthy()
    expect(screen.getAllByText(/受保护路径未改动/).length).toBeGreaterThanOrEqual(2)

    // Filter timeline to platform facts only -> Agent claim text disappears
    fireEvent.click(screen.getByRole('button', { name: '平台事实' }))
    expect(screen.queryByText('所有子任务均已合流并完成自检')).toBeNull()
    expect(screen.getByText(/代码差异核验/)).toBeTruthy()

    // Trigger 409 DECISION_ALREADY_RECORDED -> refreshes detail, shows conflict notice, NEVER auto-resubmits
    const loadsBeforeConflict = onLoadDetail.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '批准确认' }))
    expect(await screen.findByText(/该审批决策已由其他入口或协作者完成/)).toBeTruthy()
    expect(onDecide).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onLoadDetail.mock.calls.length).toBeGreaterThan(loadsBeforeConflict))

    // WS hint for this case triggers automatic GET refresh
    const loadsBeforeHint = onLoadDetail.mock.calls.length
    act(() => {
      publishKernelHintBatch({ hints: [{ kind: 'case', id: 'case_parent', seq: 11 }] })
    })
    await waitFor(() => expect(onLoadDetail.mock.calls.length).toBeGreaterThan(loadsBeforeHint))

    // Click child case to drill down and navigate back
    fireEvent.click(screen.getByText('拆分子模块 A'))
    await waitFor(() => expect(onLoadDetail).toHaveBeenCalledWith('case_child_1', expect.any(AbortSignal)))
    expect(await screen.findByRole('button', { name: '返回上级事项' })).toBeTruthy()
  })

  it('hides parent actions while the child detail is pending', async () => {
    const load = vi.fn().mockResolvedValueOnce(parentDetail).mockReturnValue(new Promise(() => {}))
    render(<CaseDetailModal caseId={parentCase.id} onLoadDetail={load} onDecide={vi.fn()} onCancel={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '批准确认' })).toBeTruthy()
    fireEvent.click(screen.getByText('拆分子模块 A'))
    expect(screen.queryByRole('button', { name: '批准确认' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消事项' })).toBeNull()
  })

  it('follows the ledger cursor and merges overlapping live events in sequence order', async () => {
    const event = (seq: number) => ({ ...parentEvents.items[0], seq, payload: { summary: `记录-${seq}` } })
    const load = vi.fn()
      .mockResolvedValueOnce({ items: Array.from({ length: 100 }, (_, i) => event(i + 1)), nextAfterSeq: 100 })
      .mockResolvedValueOnce({ items: [event(101)], nextAfterSeq: 101 })
      .mockResolvedValueOnce({ items: [event(103), event(101), event(102)], nextAfterSeq: 103 })
    render(<CaseDetailModal caseId={parentCase.id} onLoadDetail={async () => parentDetail} onLoadEvents={load} onClose={vi.fn()} />)
    expect(await screen.findByText('记录-101')).toBeTruthy()
    act(() => publishKernelHintBatch({ hints: [{ kind: 'case', id: parentCase.id, seq: 103 }] }))
    await screen.findByText('记录-103')
    expect(load.mock.calls.map((args) => args[1])).toEqual([0, 100, 101])
    expect(screen.getAllByText(/^记录-10[123]$/).map((el) => el.textContent)).toEqual(['记录-101', '记录-102', '记录-103'])
  })

  it('localizes merge_conflict auto-retry exhaustion to natural Chinese without leaking raw enum tokens', async () => {
    const conflictCase: Case = {
      id: 'case_conflict_parent',
      title: '多子模块并发汇流',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'waiting_dependencies',
      nodeId: 'integrate',
      attempt: 3,
      queueReason: 'merge_conflict',
      lastSeq: 12,
      updatedAt: '2026-12-12T05:00:00Z',
    }
    const conflictDetail: CaseDetailResponse = {
      case: conflictCase,
      protocolId: 'supervisor-refactor/v1',
      protocolHash: 'c'.repeat(64),
      configVersion: 5,
      children: [],
      dependsOn: [],
      integrationBranch: 'aib/case-case_conflict_parent',
      decisionPacket: {
        id: 'case_conflict_parent:12',
        caseId: 'case_conflict_parent',
        attempt: 3,
        nodeId: 'integrate',
        expectedSeq: 12,
        reason: 'merge_conflict',
        facts: [],
        options: [
          { id: 'retry', label: '重试', description: '重新执行并核验' },
          { id: 'reject', label: '拒绝', description: '拒绝本次请求' },
        ],
        status: 'pending',
      },
    }
    const conflictEvents: CaseEventsResponse = {
      items: [
        {
          caseId: 'case_conflict_parent',
          seq: 10,
          attempt: 2,
          type: 'case.retry_requested',
          idempotencyKey: 'k10',
          payloadHash: '2'.repeat(64),
          actor: { kind: 'system', id: 'kernel' },
          payload: { reason: 'merge_conflict' },
          recordedAt: '2026-12-12T04:50:00Z',
        },
        {
          caseId: 'case_conflict_parent',
          seq: 12,
          attempt: 3,
          type: 'case.decision_requested',
          idempotencyKey: 'k12',
          payloadHash: '3'.repeat(64),
          actor: { kind: 'system', id: 'kernel' },
          payload: { reason: 'merge_conflict' },
          recordedAt: '2026-12-12T05:00:00Z',
        },
      ],
      nextAfterSeq: 12,
    }

    render(
      <CaseDetailModal
        caseId="case_conflict_parent"
        initialCase={conflictCase}
        onLoadDetail={vi.fn().mockResolvedValue(conflictDetail)}
        onLoadEvents={vi.fn().mockResolvedValue(conflictEvents)}
        onDecide={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('当前状态说明：自动解冲突已达上限，转人工处理')).toBeTruthy()
    expect(screen.getByText('汇流存在代码冲突，已打回自动解冲突并重新验证')).toBeTruthy()
    expect(screen.getAllByText('自动解冲突已达上限，转人工处理').length).toBeGreaterThanOrEqual(2)
    expect(document.body.textContent).not.toContain('merge_conflict')
  })
})

describe('Project collaboration replaces protocol configuration', () => {
  it('loads only profiles and offers no protocol targets', async () => {
    const discoverAutomation = vi.fn().mockResolvedValue({ items: [{ id: 'p1', name: '开发岗位' }] })
    const api = { discoverAutomation } as unknown as PlatformApi
    render(<AutomationWorkbench api={api} active />)
    expect(await screen.findByText('开发岗位')).toBeTruthy()
    expect(discoverAutomation).toHaveBeenCalledExactlyOnceWith({ scope: 'personal', kind: 'profiles' }, expect.any(AbortSignal))
    expect(screen.queryByText('草案审批')).toBeNull()
    expect(routeTargetKinds).not.toContain('protocol')
    expect(routeTargetKinds).toContain('session')
  })
})

describe('Wave 4 PersonalDelegationPanel & MachineCaseLabelsSection', () => {
  it('opens candidate project disambiguation on ambiguous project query, delegates case, and evicts inbox entry on 404 read', async () => {
    const inboxEntry: CaseInboxEntry = {
      caseId: 'case_in_1',
      lastSeq: 6,
      readSeq: 2,
      case: {
        id: 'case_in_1',
        title: '跨项目排查网关 502',
        scope: { scope: 'project', id: 'proj_a' },
        status: 'running',
        nodeId: 'diagnose',
        attempt: 1,
        queueReason: '',
        lastSeq: 6,
        updatedAt: '2026-12-12T04:10:00Z',
      },
    }

    const mockApi = {
      hasLegacyCredential: false,
      listMyCaseInbox: vi.fn(async ({ cursor }) => ({ items: cursor ? [] : [inboxEntry], nextCursor: cursor ? '' : 'inbox-page' })),
      markCaseInboxRead: vi.fn(async () => {
        throw new ApiError('Not found', 404, 'NOT_FOUND')
      }),
      listMyProjects: vi.fn(async () => ({
        items: [
          { projectId: 'proj_a', name: '核心网关', writable: true },
          { projectId: 'proj_b', name: '核心网关（只读镜像）', writable: false },
        ],
      })),
      discoverAutomation: vi.fn(async () => ({
        scope: { scope: 'project', id: 'proj_a' },
        configVersion: 1,
        items: [{ id: 'incident-auto/v1', name: '故障自动诊断', version: 1, attributes: {} }],
        nextCursor: '',
        disabledKinds: [],
      })),
      delegateCase: vi.fn(async () => ({
        caseId: 'case_new_1',
        projectId: 'proj_a',
        inboxRef: '/api/v1/my/case-inbox/case_new_1',
      })),
    } as unknown as PlatformApi

    render(
      <ToastProvider>
        <PersonalDelegationPanel api={mockApi} active={true} />
      </ToastProvider>,
    )

    expect(await screen.findByText('跨项目排查网关 502')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull())
    expect(mockApi.listMyCaseInbox).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'inbox-page' }), expect.any(AbortSignal))

    // Ambiguous project query opens candidate selector with read-only viewer disabled
    fireEvent.change(screen.getByLabelText(/目标项目/), { target: { value: '核心网关' } })
    fireEvent.click(screen.getByRole('button', { name: '查找项目' }))
    expect(await screen.findByText('请选择目标项目')).toBeTruthy()
    const selectButtons = screen.getAllByRole('button', { name: '选择' })
    expect((selectButtons[0] as HTMLButtonElement).disabled).toBe(false)
    expect((selectButtons[1] as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(selectButtons[0])
    await waitFor(() => expect(mockApi.discoverAutomation).toHaveBeenCalled())

    fireEvent.change(screen.getByLabelText(/事项标题/), { target: { value: '排查上游连接池耗尽' } })
    fireEvent.change(screen.getByLabelText(/目标说明/), { target: { value: '输出只读诊断摘要并给出限流建议' } })
    fireEvent.click(screen.getByRole('button', { name: '创建跨项目事项' }))
    await waitFor(() =>
      expect(mockApi.delegateCase).toHaveBeenCalledWith({
        projectId: 'proj_a',
        protocolId: 'incident-auto/v1',
        title: '排查上游连接池耗尽',
        objective: '输出只读诊断摘要并给出限流建议',
      }),
    )

    // Marking read when revoked (404) evicts the cached entry
    fireEvent.click(screen.getByRole('button', { name: '标记已读' }))
    await waitFor(() => expect(screen.queryByText('跨项目排查网关 502')).toBeNull())
  })

  it('allows site admin to add, remove, and save machine caseLabels via PATCH /machines/{id}/case-labels', async () => {
    const machine: Machine = {
      id: 'm_1',
      ownerId: 'u1',
      name: '构建机 A',
      metadataVersion: 5,
      os: 'linux',
      arch: 'amd64',
      version: '1.0',
      instanceId: 'inst_1',
      capacity: 4,
      roots: ['/srv'],
      harnesses: [],
      lastSeen: '2026-12-12T04:00:00Z',
      online: true,
      revoked: false,
      caseLabels: ['linux-build'],
    }
    const updatedMachine: Machine = { ...machine, metadataVersion: 6, caseLabels: ['linux-build', 'gpu-a100'] }
    const mockApi = {
      updateMachineCaseLabels: vi.fn(async () => updatedMachine),
    } as unknown as PlatformApi
    const onUpdated = vi.fn()

    render(
      <ToastProvider>
        <MachineCaseLabelsSection api={mockApi} machine={machine} canEdit={true} onUpdated={onUpdated} />
      </ToastProvider>,
    )

    expect(screen.getByText('linux-build')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('新增调度标签'), { target: { value: 'gpu-a100' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.click(screen.getByRole('button', { name: '保存标签' }))

    await waitFor(() =>
      expect(mockApi.updateMachineCaseLabels).toHaveBeenCalledWith('m_1', {
        expectedVersion: 5,
        caseLabels: ['linux-build', 'gpu-a100'],
      }),
    )
    expect(onUpdated).toHaveBeenCalledWith(updatedMachine)
  })

})

describe('Project workspace discovery', () => {
  const sampleProject: Project = {
    id: 'proj_1',
    name: '核心服务',
    ownerId: 'u1',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    myRole: 'owner',
  }

  it('gracefully degrades 404 from probeMachineWorkspace to "尚未初始化工作区" in ProjectView', async () => {
    const machine: Machine = {
      id: 'm_1',
      ownerId: 'u1',
      name: '开发节点',
      os: 'linux',
      arch: 'amd64',
      version: '1.0',
      instanceId: 'inst_1',
      capacity: 4,
      roots: ['/srv'],
      harnesses: [],
      lastSeen: '2026-12-13T00:00:00Z',
      online: true,
      revoked: false,
      workspaceProbe: true,
    }
    const detail: ProjectDetail = {
      project: sampleProject,
      members: [
        {
          user: { id: 'u1', email: 'u1@example.test', name: 'Owner' },
          role: 'owner',
          joinedAt: '2026-12-10T00:00:00Z',
        },
      ],
      locations: [
        {
          id: 'loc_1',
          projectId: 'proj_1',
          machineId: 'm_1',
          machineName: '开发节点',
          cwd: '/srv/uninitialized',
          mode: 'attached',
          createdAt: '2026-12-10T00:00:00Z',
        },
      ],
    }
    const onProbeWorkspace = vi.fn(async () => {
      throw new ApiError('Workspace not found', 404, 'NOT_FOUND')
    })

    render(
      <ToastProvider>
        <ProjectView
          project={sampleProject}
          detail={detail}
          detailLoading={false}
          detailError={null}
          currentUserId="u1"
          origin="https://controller.example"
          machines={[machine]}
          sessions={[]}
          onRefresh={vi.fn()}
          onStartChat={vi.fn()}
          onOpenSession={vi.fn()}
          onOpenHarnesses={vi.fn()}
          onAddLocation={vi.fn()}
          onRemoveLocation={vi.fn()}
          onCreateInvitation={vi.fn()}
          onRevokeInvitation={vi.fn()}
          onRemoveMember={vi.fn()}
          onProbeWorkspace={onProbeWorkspace}
        />
      </ToastProvider>,
    )

    expect(await screen.findByText('尚未初始化工作区')).toBeTruthy()
    expect(screen.queryByText(/Workspace not found/)).toBeNull()
  })

})
