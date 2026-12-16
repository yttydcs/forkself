import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import { CaseDetailModal } from '@/case-detail-modal'
import { publishKernelHintBatch } from '@/kernel-hints'
import type {
  AutomationDraft,
  AutomationInventory,
  AutomationReleaseRecord,
  Case,
  CaseDetailResponse,
  CaseEventsResponse,
  CaseInboxEntry,
} from '@/kernel-contract'
import { ToastProvider } from '@/toast'
import type { Machine, Project, ProjectDetail, Workspace } from '@/types'
import { ProjectView } from '@/project-view'
import { buildBuiltinAutomationTemplate } from './automation-templates'
import { AutomationWorkbench } from './AutomationWorkbench'
import { MachineCaseLabelsSection } from './MachineCaseLabelsSection'
import { PersonalDelegationPanel } from './PersonalDelegationPanel'
import { MessagesFlowGraph } from '@/messages-flow-graph'
import { MessagesRoutesView } from '@/messages-routes-view'
import type { MessageRoute } from '@/message-contract'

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

describe('Wave 4 AutomationWorkbench: releases rollback, draft approval, validate & dry-run', () => {
  const sampleProject: Project = {
    id: 'proj_1',
    name: '核心服务',
    ownerId: 'u1',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    myRole: 'owner',
  }

  it('rejects write scripts and repo-only scripts for fleet inspection', () => {
    const result = buildBuiltinAutomationTemplate('script-inspection', {
      scope: { scope: 'personal' },
      scripts: [
        { id: 'write', name: '修改', attributes: { casePurpose: 'scoped_write' } },
        { id: 'repo', name: '仓库', attributes: { casePurpose: 'read_only', execMode: 'repo' } },
      ],
    })
    expect(JSON.stringify(result.changes)).toContain('REPLACE_WITH_ENABLED_SCRIPT_ID')
    expect(result.hint).toContain('只读脚本')
  })

  it('aborts a manual project refresh on a hint and ignores late results after switching projects', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    let delay = false
    const signals: AbortSignal[] = []
    const discoverAutomation = async ({ scopeId, kind }: { scopeId: string; kind: string }, signal: AbortSignal) => {
      if (delay && scopeId === 'proj_1') {
        if (kind === 'protocols') signals.push(signal)
        await pending
      }
      return {
        scope: { scope: 'project', id: scopeId }, configVersion: 1, disabledKinds: [],
        items: kind === 'profiles' ? [{ id: 'worker', name: `岗位-${scopeId}`, attributes: {} }] : [],
      }
    }
    const list = async () => ({ items: [], nextCursor: '' })
    const api = { discoverAutomation, listAutomationReleases: list, listAutomationDrafts: list } as unknown as PlatformApi
    const projects = [sampleProject, { ...sampleProject, id: 'proj_2', name: '第二项目' }]
    const view = (id: string) => (
      <ToastProvider>
        <AutomationWorkbench api={api} active projects={projects} focusScope={{ scope: { scope: 'project', id }, nonce: 1 }} />
      </ToastProvider>
    )
    const { rerender } = render(view('proj_1'))
    await screen.findByText('岗位-proj_1')
    delay = true
    fireEvent.click(screen.getByRole('button', { name: '刷新自动化配置' }))
    act(() => publishKernelHintBatch({ hints: [{ kind: 'draft', id: 'd', seq: 1 }] }))
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
    rerender(view('proj_2'))
    await screen.findByText('岗位-proj_2')
    expect(signals[1].aborted).toBe(true)
    await act(async () => release())
    expect(screen.queryByText('岗位-proj_1')).toBeNull()
    expect(screen.getByText('岗位-proj_2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '草案审批' }))
    fireEvent.click(screen.getByRole('button', { name: '校验与预演新草案' }))
    fireEvent.click(screen.getByRole('button', { name: /只读调查（Agent）/ }))
    const editor = screen.getByLabelText(/变更集内容/) as HTMLTextAreaElement
    expect(JSON.parse(editor.value).profiles[0].scope).toEqual({ scope: 'project', id: 'proj_2' })
  })

  it('displays published profiles/protocols/routes, approves drafts, handles rollback, and runs validate/dry-run', async () => {
    const releases: AutomationReleaseRecord[] = [
      {
        version: 2,
        approvedBy: 'u1',
        recordedAt: '2026-12-12T03:00:00Z',
        manifest: { profiles: { worker: 2 }, protocols: { 'code-change/v1': 2 }, routes: {} },
      },
      {
        version: 1,
        approvedBy: 'u1',
        recordedAt: '2026-12-11T03:00:00Z',
        manifest: { profiles: { worker: 1 }, protocols: { 'code-change/v1': 1 }, routes: {} },
      },
    ]
    const pendingDraft: AutomationDraft = {
      draftId: 'draft_1',
      baseVersion: 2,
      candidateHash: 'f'.repeat(64),
      status: 'pending',
      summaryCard: {
        changes: ['设置协议 code-change/v1'],
        triggers: ['项目故障源'],
        effects: ['新增代码验收门禁'],
      },
    }

    const mockApi = {
      hasLegacyCredential: false,
      discoverAutomation: vi.fn(async ({ kind }: { kind: string }): Promise<AutomationInventory> => ({
        scope: { scope: 'personal' },
        configVersion: 2,
        items:
          kind === 'profiles'
            ? [{ id: 'worker', name: '工程执行岗位', version: 2, attributes: {} }]
            : kind === 'protocols'
              ? [{ id: 'code-change/v1', name: '代码变更协议', version: 2, attributes: {} }]
              : [{ id: 'rt_1', name: '告警触发路由', attributes: {} }],
        nextCursor: '',
        disabledKinds: [],
      })),
      listAutomationDrafts: vi.fn(async ({ cursor }) => ({ items: cursor ? [] : [pendingDraft], nextCursor: cursor ? '' : 'draft-page' })),
      getAutomationDraft: vi.fn(async () => ({ ...pendingDraft, candidate: { baseVersion: 2 } })),
      decideAutomationDraft: vi.fn(async () => ({ version: 3, candidateHash: pendingDraft.candidateHash })),
      listAutomationReleases: vi.fn(async ({ cursor }) => ({ items: [releases[cursor ? 1 : 0]], nextCursor: cursor ? '' : 'release-page' })),
      rollbackAutomation: vi.fn(async () => ({ version: 3, rollbackOf: 1, candidateHash: 'e'.repeat(64) })),
      validateAutomation: vi.fn(async () => ({
        valid: false,
        candidateHash: 'c'.repeat(64),
        issues: [{ path: 'protocols[0].judgePaths', code: 'INVALID_PROTOCOL', message: '写代码协议至少需声明一条受保护路径' }],
        summary: { changes: ['设置协议 code-change/v1'], triggers: [], effects: [] },
      })),
      dryRunAutomation: vi.fn(async () => ({
        candidateHash: 'c'.repeat(64),
        matched: 1,
        created: 1,
        merged: 0,
        trace: [],
        stops: [{ caseId: 'sim_1', nodeId: 'verify', kind: 'missing_outcome', provenance: 'simulation', recordedAt: '2026-12-12T04:00:00Z' }],
        simulated: true,
      })),
      applyAutomation: vi.fn(async () => pendingDraft),
    } as unknown as PlatformApi

    render(
      <ToastProvider>
        <AutomationWorkbench api={mockApi} active={true} projects={[sampleProject]} />
      </ToastProvider>,
    )

    expect(await screen.findByText('工程执行岗位')).toBeTruthy()
    expect(screen.getByText('代码变更协议')).toBeTruthy()
    expect(screen.getByText('版本 v2')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    await screen.findByRole('button', { name: '回滚到此版本' })
    expect(mockApi.listAutomationReleases).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'release-page' }), expect.any(AbortSignal))
    expect(screen.getByText('版本 v2')).toBeTruthy()

    // Trigger Rollback to v1
    fireEvent.click(screen.getByRole('button', { name: '回滚到此版本' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认回滚' }))
    await waitFor(() =>
      expect(mockApi.rollbackAutomation).toHaveBeenCalledWith({
        scope: { scope: 'personal' },
        expectedVersion: 2,
        targetVersion: 1,
      }),
    )

    // Switch to Drafts tab -> run validate & dry-run -> approve draft
    fireEvent.click(screen.getByRole('button', { name: '草案审批' }))
    expect(await screen.findByText('设置协议 code-change/v1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull())
    expect(mockApi.listAutomationDrafts).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'draft-page' }), expect.any(AbortSignal))

    fireEvent.click(screen.getByRole('button', { name: '校验与预演新草案' }))
    fireEvent.click(screen.getByRole('button', { name: '运行校验' }))
    expect(await screen.findByText('存在配置问题')).toBeTruthy()
    expect(screen.getByText(/写代码协议至少需声明一条受保护路径/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '模拟预演' }))
    expect(await screen.findByText(/等待外部脚本或审批结果/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '批准发布' }))
    await waitFor(() =>
      expect(mockApi.decideAutomationDraft).toHaveBeenCalledWith('draft_1', {
        candidateHash: pendingDraft.candidateHash,
        expectedVersion: 2,
        optionId: 'approve',
      }),
    )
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

  it('renders protocol targets in MessagesFlowGraph and submits protocol routes as automation config drafts in MessagesRoutesView', async () => {
    const protocolRoute: MessageRoute = {
      id: 'rt_proto_1',
      scope: 'project',
      projectId: 'proj_1',
      ownerId: 'u1',
      name: '告警触发自动诊断',
      description: '',
      deliveryClass: 'notification',
      enabled: true,
      policy: { cooldownSeconds: 0 },
      version: 1,
      sources: [
        {
          id: 'src_1',
          routeId: 'rt_proto_1',
          sourceKind: 'project_health',
          sourceRef: 'proj_1',
          sourceName: '项目健康源',
          emitterMode: 'lifecycle',
          eventTypes: ['alert.fired'],
          createdAt: '2026-12-12T04:00:00Z',
        },
      ],
      targets: [
        {
          id: 'tgt_1',
          routeId: 'rt_proto_1',
          targetKind: 'protocol',
          targetId: 'incident-auto/v1',
          targetName: '故障自动排查',
          enabled: true,
          status: 'active',
          targetConfig: {
            activeKey: { fields: ['sourceId', 'eventType'] },
            coalesceSeconds: 60,
            cooldownSeconds: 300,
          },
          createdAt: '2026-12-12T04:00:00Z',
          updatedAt: '2026-12-12T04:00:00Z',
        },
      ],
      createdAt: '2026-12-12T04:00:00Z',
      updatedAt: '2026-12-12T04:00:00Z',
    }

    const { unmount } = render(<MessagesFlowGraph routes={[protocolRoute]} />)
    expect(screen.getByText('故障自动排查')).toBeTruthy()
    expect(screen.getByText('触发协议')).toBeTruthy()
    unmount()

    const mockApi = {
      hasLegacyCredential: false,
      currentUser: { id: 'u1', email: 'u1@example.test', name: 'Alex' },
      discoverAutomation: vi.fn(async () => ({
        scope: { scope: 'project', id: 'proj_1' },
        configVersion: 2,
        items: [{ id: 'incident-auto/v1', name: '故障自动排查', version: 1, attributes: {} }],
        nextCursor: '',
        disabledKinds: [],
      })),
      applyAutomation: vi.fn(async () => ({
        draftId: 'draft_rt_1',
        baseVersion: 2,
        candidateHash: 'a'.repeat(64),
        status: 'pending',
        summaryCard: { changes: ['设置路由 rt_proto_1'], triggers: [], effects: [] },
      })),
      updateMessageRoute: vi.fn(),
    } as unknown as PlatformApi

    render(
      <ToastProvider>
        <MessagesRoutesView
          api={mockApi}
          routeId="rt_proto_1"
          routes={[protocolRoute]}
          sources={[]}
          channels={[]}
          scripts={[]}
          projects={[{ id: 'proj_1', name: '核心网关', ownerId: 'u1', createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', myRole: 'owner' }]}
          sessions={[]}
          tables={[]}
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

    expect(await screen.findByText(/包含「触发协议」目标的路由须经自动化配置审批发布/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '提交配置草案' }))
    await waitFor(() => expect(mockApi.applyAutomation).toHaveBeenCalledTimes(1))
    expect(mockApi.updateMessageRoute).not.toHaveBeenCalled()
  })
})

describe('Day-1 Automation UX: builtin templates, quick run, rich discover attributes, delegation workspace & workspace-probe 404', () => {
  const sampleProject: Project = {
    id: 'proj_1',
    name: '核心服务',
    ownerId: 'u1',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    myRole: 'owner',
  }

  const sampleWorkspaces: Workspace[] = [
    {
      id: 'ws_main_1',
      projectId: 'proj_1',
      machineId: 'm_1',
      name: '主工作区',
      kind: 'main',
      path: '/srv/core',
      branchName: 'main',
      status: 'ready',
      isDefault: true,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
    },
  ]

  sampleWorkspaces.unshift({ ...sampleWorkspaces[0], id: 'stale', name: '待重建', needsRebuild: true })

  it('fills 3 valid builtin templates with discovered labels/scripts, shows rich discover summaries, and runs a published protocol with workspace', async () => {
    const createdCase: Case = {
      id: 'case_quick_1',
      title: '巡检核心接口',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'queued',
      nodeId: 'inspect',
      attempt: 1,
      queueReason: '',
      lastSeq: 1,
      updatedAt: '2026-12-13T05:00:00Z',
    }
    const mockApi = {
      hasLegacyCredential: false,
      currentUser: { id: 'u1', email: 'u1@example.test', name: 'Alex' },
      discoverAutomation: vi.fn(async ({ kind, scope, scopeId }: { kind: string; scope: 'personal' | 'project' | 'system'; scopeId?: string }): Promise<AutomationInventory> => ({
        scope: scope === 'project' ? { scope: 'project', id: scopeId } : { scope: 'personal', id: 'u1' },
        configVersion: 3,
        items:
          kind === 'profiles'
            ? [{ id: 'worker', name: '工程岗位', version: 1, attributes: {} }]
            : kind === 'protocols'
              ? [
                  {
                    id: 'code-change/v1',
                    name: '代码修改验收',
                    version: 1,
                    attributes: { autonomy: 'L1', requiresWorkspace: true },
                  },
                ]
              : kind === 'scripts'
                ? [
                    {
                      id: 'scr_health',
                      name: '接口健康巡检',
                      version: 4,
                      attributes: { casePurpose: 'read_only', caseMetrics: ['healthy', 'latency_ms'] },
                    },
                  ]
                : kind === 'machines'
                  ? [
                      {
                        id: 'm_win',
                        name: '开发机 Windows',
                        version: 2,
                        attributes: {
                          online: true,
                          os: 'windows',
                          caseLabels: ['win-dev'],
                          harnesses: ['codex', 'claude'],
                        },
                      },
                    ]
                  : [],
        nextCursor: '',
        disabledKinds: [],
      })),
      listAutomationDrafts: vi.fn(async () => ({ items: [], nextCursor: '' })),
      listAutomationReleases: vi.fn(async () => ({ items: [], nextCursor: '' })),
      listWorkspaces: vi.fn(async () => sampleWorkspaces),
      createCase: vi.fn(async () => createdCase),
      getCase: vi.fn(async (): Promise<CaseDetailResponse> => ({
        case: createdCase,
        protocolId: 'code-change/v1',
        protocolHash: 'a'.repeat(64),
        configVersion: 3,
        children: [],
        dependsOn: [],
      })),
      listCaseEvents: vi.fn(async (): Promise<CaseEventsResponse> => ({ items: [], nextAfterSeq: 0 })),
    } as unknown as PlatformApi

    render(
      <ToastProvider>
        <AutomationWorkbench api={mockApi} active={true} projects={[sampleProject]} />
      </ToastProvider>,
    )

    // Switch to project scope to exercise workspace binding on quick-run
    fireEvent.click(screen.getByRole('combobox', { name: '配置作用域' }))
    fireEvent.click(await screen.findByRole('option', { name: '项目 · 核心服务' }))

    // Rich discover summaries render protocol autonomy/requiresWorkspace, machine labels/harnesses, and script casePurpose/caseMetrics
    expect(await screen.findByText('代码修改验收')).toBeTruthy()
    expect(screen.getByText('L1')).toBeTruthy()
    expect(screen.getByText('需工作区')).toBeTruthy()
    expect(screen.getByText('开发机 Windows')).toBeTruthy()
    expect(screen.getByText('win-dev')).toBeTruthy()
    expect(screen.getByText('接口健康巡检')).toBeTruthy()
    expect(screen.getByText('latency_ms')).toBeTruthy()

    await waitFor(() => expect(mockApi.listWorkspaces).toHaveBeenCalledWith({ projectId: 'proj_1' }, expect.any(AbortSignal)))

    // Quick-run published protocol with required workspace pre-selected
    fireEvent.click(screen.getByRole('button', { name: '立即运行 代码修改验收' }))
    expect(screen.getByText(/该协议需要绑定项目工作区才能执行/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/事项标题/), { target: { value: '巡检核心接口' } })
    fireEvent.change(screen.getByLabelText(/任务目标/), { target: { value: '检查接口延迟与错误率' } })
    fireEvent.click(screen.getByRole('button', { name: '立即运行' }))
    await waitFor(() =>
      expect(mockApi.createCase).toHaveBeenCalledWith({
        scope: { scope: 'project', id: 'proj_1' },
        protocolId: 'code-change/v1',
        title: '巡检核心接口',
        objective: '检查接口延迟与错误率',
        workspaceId: 'ws_main_1',
      }),
    )
    expect(await screen.findByText('case_quick_1')).toBeTruthy()

    // Switch to Drafts tab -> verify all 3 built-in templates produce valid JSON changesets
    fireEvent.click(screen.getByRole('button', { name: '草案审批' }))
    fireEvent.click(screen.getByRole('button', { name: '校验与预演新草案' }))
    const editor = screen.getByLabelText(/变更集内容/) as HTMLTextAreaElement

    // 1) 只读调查（Agent）
    fireEvent.click(screen.getByRole('button', { name: /只读调查（Agent）/ }))
    const tpl1 = JSON.parse(editor.value)
    expect(tpl1.profiles[0].defaults.canWriteCode).toBe(false)
    expect(tpl1.profiles[0].defaults.preferences[0].accountPoolId).toBeUndefined()
    expect(tpl1.profiles[0].defaults.machineLabels).toEqual(['win-dev'])
    expect(tpl1.protocols[0].nodes.investigate.next.reported).toBe('$succeeded')

    // 2) 脚本巡检（Exec + 规则门禁）
    fireEvent.click(screen.getByRole('button', { name: /脚本巡检（Exec \+ 规则门禁）/ }))
    const tpl2 = JSON.parse(editor.value)
    expect(tpl2.protocols[0].nodes.inspect.machineLabels).toEqual(['os:linux'])
    expect(tpl2.protocols[0].nodes.inspect.script).toEqual({ id: 'scr_health', version: 4 })
    expect(tpl2.protocols[0].nodes.verify_exit.checks[0]).toEqual({ kind: 'exitCode', from: 'inspect', equals: 0 })

    // 3) 代码修改与验收（Agent + 测试 + 人工批准）
    fireEvent.click(screen.getByRole('button', { name: /代码修改与验收/ }))
    const tpl3 = JSON.parse(editor.value)
    expect(tpl3.profiles[0].defaults.canWriteCode).toBe(true)
    expect(tpl3.protocols[0].nodes.verify.runOn).toBe('workspace')
    expect(tpl3.protocols[0].nodes.accept.checks).toEqual([
      { kind: 'exitCode', from: 'verify', equals: 0 },
      { kind: 'judgePathsUnchanged' },
    ])
    expect(tpl3.protocols[0].nodes.review.mode).toBe('human')
  })

  it('shows protocol load error with retry button, requires workspace when protocol demands it, and passes workspaceId on delegation', async () => {
    let protoAttempt = 0
    const mockApi = {
      hasLegacyCredential: false,
      listMyCaseInbox: vi.fn(async () => ({ items: [], nextCursor: '' })),
      listMyProjects: vi.fn(async () => ({
        items: [{ projectId: 'proj_1', name: '核心服务', writable: true }],
      })),
      discoverAutomation: vi.fn(async () => {
        protoAttempt += 1
        if (protoAttempt === 1) throw new ApiError('上游暂时不可用', 503, 'UPSTREAM_ERROR')
        return {
          scope: { scope: 'project', id: 'proj_1' },
          configVersion: 2,
          items: [
            {
              id: 'code-change/v1',
              name: '代码变更协议',
              version: 2,
              attributes: { autonomy: 'L1', requiresWorkspace: true },
            },
          ],
          nextCursor: '',
          disabledKinds: [],
        }
      }),
      listWorkspaces: vi.fn(async () => sampleWorkspaces),
      delegateCase: vi.fn(async () => ({
        caseId: 'case_del_ws',
        projectId: 'proj_1',
        inboxRef: '/api/v1/my/case-inbox/case_del_ws',
      })),
    } as unknown as PlatformApi

    render(
      <ToastProvider>
        <PersonalDelegationPanel api={mockApi} active={true} />
      </ToastProvider>,
    )

    fireEvent.change(screen.getByLabelText(/目标项目/), { target: { value: '核心服务' } })
    fireEvent.click(screen.getByRole('button', { name: '查找项目' }))

    // Protocol load failure shows explicit error + retry button instead of empty warning
    expect(await screen.findByText(/读取目标项目协议失败：上游暂时不可用/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('需选择工作区')).toBeTruthy()

    // Submitting without workspace shows validation error because requiresWorkspace is true
    fireEvent.change(screen.getByLabelText(/事项标题/), { target: { value: '修复工作区任务' } })
    fireEvent.change(screen.getByLabelText(/目标说明/), { target: { value: '完成测试并验收' } })
    fireEvent.click(screen.getByRole('button', { name: '创建跨项目事项' }))
    expect(await screen.findByText(/所选协议要求绑定项目工作区/)).toBeTruthy()
    expect(mockApi.delegateCase).not.toHaveBeenCalled()

    // Select workspace and submit -> forwards workspaceId
    fireEvent.click(screen.getByRole('combobox', { name: '目标项目工作区' }))
    const ready = await screen.findByRole('option', { name: /主工作区/ })
    expect(screen.queryByRole('option', { name: /待重建/ })).toBeNull()
    fireEvent.click(ready)
    fireEvent.click(screen.getByRole('button', { name: '创建跨项目事项' }))
    await waitFor(() =>
      expect(mockApi.delegateCase).toHaveBeenCalledWith({
        projectId: 'proj_1',
        protocolId: 'code-change/v1',
        title: '修复工作区任务',
        objective: '完成测试并验收',
        workspaceId: 'ws_main_1',
      }),
    )
  })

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

  it.each([true, false])('keeps the project target when launching a config agent (workspace available: %s)', async (withWorkspace) => {
    const sampleProject: Project = {
      id: 'proj_cfg_1',
      name: '配置目标项目',
      ownerId: 'u1',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
      myRole: 'owner',
    }
    const platformMachine: Machine = {
      id: 'm_cfg_1',
      ownerId: 'u1',
      name: '配置主机 Linux',
      os: 'linux',
      arch: 'amd64',
      version: '1.2',
      instanceId: 'inst_cfg_1',
      capacity: 4,
      roots: ['/srv/work'],
      harnesses: [
        {
          id: 'codex',
          name: 'Codex',
          protocol: 'codex-app-server',
          available: true,
          capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
        },
        {
          id: 'antigravity',
          name: 'Antigravity',
          protocol: 'acp',
          available: true,
          capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
        },
      ],
      lastSeen: '2026-12-13T00:00:00Z',
      online: true,
      revoked: false,
    }
    const projectWorkspaces: Workspace[] = [
      {
        id: 'ws_cfg_main',
        projectId: 'proj_cfg_1',
        machineId: 'm_cfg_1',
        name: '配置项目主工作区',
        kind: 'main',
        path: '/srv/work/proj_cfg_1',
        branchName: 'main',
        isDefault: true,
        status: 'ready',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
    ]

    const createSession = vi.fn(async () => ({
      id: 'sess_cfg_99',
      projectId: 'proj_cfg_1',
      ...(withWorkspace ? { workspaceId: 'ws_cfg_main' } : {}),
      machineId: 'm_cfg_1',
      harnessId: 'codex',
      modelId: 'gpt-5-codex',
      cwd: '/srv/work/proj_cfg_1',
      title: '自动化配置助手',
      status: 'opening' as const,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    }))
    const sendMessage = vi.fn(async () => ({ commandId: 'cmd_cfg_1' }))
    const onOpenSession = vi.fn()

    const mockApi = {
      hasLegacyCredential: false,
      currentUser: { id: 'u1', email: 'u1@example.test', name: 'Owner' },
      discoverAutomation: vi.fn(async ({ kind }: { kind: string }): Promise<AutomationInventory> => ({
        scope: { scope: 'project', id: 'proj_cfg_1' },
        configVersion: 1,
        items:
          kind === 'machines'
            ? [
                {
                  id: 'm_offline',
                  name: '离线机器',
                  attributes: { online: false, os: 'linux', harnesses: ['codex'] },
                },
                {
                  id: 'm_cfg_1',
                  name: '配置主机 Linux',
                  attributes: { online: true, os: 'linux', harnesses: ['antigravity', 'codex'] },
                },
              ]
            : kind === 'models'
              ? [
                  {
                    id: 'm_cfg_1:codex',
                    name: 'codex',
                    attributes: {
                      machineId: 'm_cfg_1',
                      harnessId: 'codex',
                      status: 'ready',
                      models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex' }],
                    },
                  },
                ]
              : [],
        nextCursor: '',
        disabledKinds: [],
      })),
      listAutomationDrafts: vi.fn(async () => ({ items: [], nextCursor: '' })),
      listAutomationReleases: vi.fn(async () => ({ items: [], nextCursor: '' })),
      listWorkspaces: vi.fn(async () => withWorkspace ? projectWorkspaces : []),
      createSession,
      sendMessage,
    } as unknown as PlatformApi

    // Without onOpenSession, button is hidden
    const hiddenView = render(
      <ToastProvider>
        <AutomationWorkbench api={mockApi} active={true} projects={[sampleProject]} machines={[platformMachine]} />
      </ToastProvider>,
    )
    expect(screen.queryByRole('button', { name: '用 Agent 对话配置' })).toBeNull()
    hiddenView.unmount()

    // With onOpenSession and non-legacy credential, button is shown and launches config session
    render(
      <ToastProvider>
        <AutomationWorkbench
          api={mockApi}
          active={true}
          projects={[sampleProject]}
          machines={[platformMachine]}
          onOpenSession={onOpenSession}
        />
      </ToastProvider>,
    )

    // Switch to project scope to exercise project workspace binding
    fireEvent.click(screen.getByRole('combobox', { name: '配置作用域' }))
    fireEvent.click(await screen.findByRole('option', { name: '项目 · 配置目标项目' }))
    await waitFor(() => expect(mockApi.listWorkspaces).toHaveBeenCalledWith({ projectId: 'proj_cfg_1' }, expect.any(AbortSignal)))

    fireEvent.click(screen.getByRole('button', { name: '用 Agent 对话配置' }))
    expect(await screen.findByText(withWorkspace ? /工作区：配置项目主工作区/ : '工作目录：/srv/work')).toBeTruthy()
    await waitFor(() =>
      expect(mockApi.discoverAutomation).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'project', scopeId: 'proj_cfg_1', kind: 'models' }),
        expect.any(AbortSignal),
      ),
    )

    const promptInput = screen.getByLabelText('配置需求描述') as HTMLTextAreaElement
    fireEvent.change(promptInput, { target: { value: '帮我起草一条每天巡检慢查询的只读协议' } })

    fireEvent.click(screen.getByRole('button', { name: '开始对话配置' }))

    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1))
    expect(createSession).toHaveBeenCalledWith({
      projectId: 'proj_cfg_1',
      automationTargetScope: 'project',
      ...(withWorkspace ? { workspaceId: 'ws_cfg_main' } : {}),
      machineId: 'm_cfg_1',
      harnessId: 'codex',
      modelId: 'gpt-5-codex',
      cwd: withWorkspace ? '/srv/work/proj_cfg_1' : '/srv/work',
      title: '自动化配置助手',
      automationScopes: ['automation_config'],
      autoApprove: true,
    })

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    expect(sendMessage).toHaveBeenCalledWith('sess_cfg_99', {
      text: expect.stringContaining('帮我起草一条每天巡检慢查询的只读协议'),
    })
    expect(sendMessage).toHaveBeenCalledWith('sess_cfg_99', {
      text: expect.stringContaining('aib automation discover'),
    })
    expect(onOpenSession).toHaveBeenCalledWith('sess_cfg_99')
  })

  it.each(['personal', 'global'])('launches a %s config agent from an authorized directory', async (target) => {
    const legacyApi = {
      hasLegacyCredential: true,
      discoverAutomation: vi.fn(),
      listAutomationDrafts: vi.fn(),
      listAutomationReleases: vi.fn(),
    } as unknown as PlatformApi
    const legacyView = render(
      <ToastProvider>
        <AutomationWorkbench api={legacyApi} active={true} onOpenSession={vi.fn()} />
      </ToastProvider>,
    )
    expect(screen.queryByRole('button', { name: '用 Agent 对话配置' })).toBeNull()
    legacyView.unmount()

    const createSession = vi.fn(async () => ({
      id: 'sess_personal_cfg',
      machineId: 'm_personal',
      harnessId: 'antigravity',
      cwd: '/srv/personal',
      title: '自动化配置助手',
      status: 'opening' as const,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    }))
    const sendMessage = vi.fn(async () => ({ commandId: 'cmd_p1' }))
    const onOpenSession = vi.fn()
    const personalMachine: Machine = {
      id: 'm_personal',
      ownerId: 'u1',
      name: '个人节点',
      os: 'linux',
      arch: 'amd64',
      version: '1.2',
      instanceId: 'inst_p1',
      capacity: 4,
      roots: ['/srv/personal'],
      harnesses: [
        {
          id: 'antigravity',
          name: 'Antigravity',
          protocol: 'acp',
          available: true,
          capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
        },
      ],
      lastSeen: '2026-12-13T00:00:00Z',
      online: true,
      revoked: false,
    }
    const mockApi = {
      hasLegacyCredential: false,
      currentUser: { id: 'u1', email: 'u1@example.test', name: 'Owner' },
      machines: vi.fn(async () => [personalMachine]),
      discoverAutomation: vi.fn(async ({ kind }: { kind: string }): Promise<AutomationInventory> => ({
        scope: { scope: 'personal' },
        configVersion: 0,
        items:
          kind === 'machines'
            ? [{ id: 'm_personal', name: '个人节点', attributes: { online: true, os: 'linux', harnesses: ['antigravity'] } }]
            : [],
        nextCursor: '',
        disabledKinds: [],
      })),
      listAutomationDrafts: vi.fn(async () => ({ items: [], nextCursor: '' })),
      listAutomationReleases: vi.fn(async () => ({ items: [], nextCursor: '' })),
      createSession,
      sendMessage,
    } as unknown as PlatformApi

    render(
      <ToastProvider>
        <AutomationWorkbench api={mockApi} active={true} isAdmin={target === 'global'} onOpenSession={onOpenSession} />
      </ToastProvider>,
    )

    fireEvent.click(screen.getByRole('combobox', { name: '配置作用域' }))
    if (target === 'global') {
      fireEvent.click(await screen.findByRole('option', { name: '系统全局' }))
    } else {
      expect(screen.queryByRole('option', { name: '系统全局' })).toBeNull()
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    }
    fireEvent.click(screen.getByRole('button', { name: '用 Agent 对话配置' }))
    expect(await screen.findByText('工作目录：/srv/personal')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('配置需求描述'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话配置' }))

    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1))
    expect(createSession).toHaveBeenCalledWith({
      automationTargetScope: target,
      machineId: 'm_personal',
      harnessId: 'antigravity',
      cwd: '/srv/personal',
      title: '自动化配置助手',
      automationScopes: ['automation_config'],
      autoApprove: true,
    })
    expect(sendMessage).not.toHaveBeenCalled()
    expect(onOpenSession).toHaveBeenCalledWith('sess_personal_cfg')
  })
})
