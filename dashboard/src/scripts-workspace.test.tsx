import { isValidScriptCaseMetric } from './script-contract'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { ProjectView } from './project-view'
import { ScriptRunLogViewer, ScriptRunPane } from './script-run-console'
import { isValidScriptTimeoutSeconds } from './script-contract'
import type { ScriptDetail, ScriptRun, ScriptSummary } from './script-contract'
import { ScriptsWorkspace } from './scripts-workspace'
import { ToastProvider } from './toast'
import type { Machine, Project } from './types'
import { WorkspaceCanvas } from './workspace-canvas'
import { activeWorkspace, createWorkspaceState, findScriptRunView, openResource, panesOf } from './workspace-state'

vi.mock('./content-editor', () => ({
  ContentEditor: ({
    value,
    onChange,
    disabled,
    readOnly,
    'aria-label': label,
  }: {
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    readOnly?: boolean
    'aria-label'?: string
  }) => (
    <textarea
      aria-label={label ?? '脚本代码'}
      value={value}
      disabled={disabled}
      readOnly={readOnly}
      onChange={(event) => {
        if (!disabled && !readOnly) onChange(event.target.value)
      }}
    />
  ),
}))

const sampleProjects: Project[] = [
  { id: 'project_1', name: '核心服务', ownerId: 'user_1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z', myRole: 'owner' },
  { id: 'project_2', name: '只读项目', ownerId: 'user_other', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z', myRole: 'viewer' },
]

const sampleMachines: Machine[] = [
  {
    id: 'machine_1',
    name: 'Build Node A',
    os: 'linux',
    arch: 'amd64',
    version: '1.0.0',
    instanceId: 'inst_1',
    capacity: 4,
    roots: ['/workspace'],
    harnesses: [],
    lastSeen: '2026-12-04T00:00:00Z',
    online: true,
    revoked: false,
  },
  {
    id: 'cluster_1',
    name: 'K8s 弹性构建池',
    kind: 'kubernetes_cluster',
    os: 'linux',
    arch: 'amd64',
    version: '1.0.0',
    instanceId: 'inst_2',
    capacity: 32,
    roots: ['/workspace'],
    harnesses: [],
    lastSeen: '2026-12-04T00:00:00Z',
    online: true,
    revoked: false,
  },
]

const repoScriptSummary: ScriptSummary = {
  id: 'scr_ci_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: 'CI 单元测试',
  description: '每次提交跑 go test',
  runtime: 'shell',
  executionMode: 'repo',
  branch: 'main',
  machineId: 'cluster_1',
  concurrencyPolicy: 'queue',
  timeoutSeconds: 600,
  cronEnabled: false,
  version: 2,
  lastRunStatus: 'succeeded',
  lastRunAt: '2026-12-04T01:00:00Z',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T01:00:00Z',
}

const repoScriptDetail: ScriptDetail = {
  ...repoScriptSummary,
  code: '#!/usr/bin/env bash\ngo test ./...\n',
  envVars: [
    { key: 'DEPLOY_TOKEN', isSecret: true, hasValue: true },
    { key: 'ENV_NAME', value: 'staging', isSecret: false, hasValue: true },
  ],
}

function makeApi(): PlatformApi {
  const api = new PlatformApi('https://controller.example')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'user_1', name: 'Owner', email: 'owner@example.test' })
  return api
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Phase 3 Scripts module', () => {
  it('creates inline personal and repo project scripts, enforces viewer role restrictions', async () => {
    const api = makeApi()
    vi.spyOn(api, 'scripts').mockResolvedValue({ scripts: [] })
    const createdInline: ScriptDetail = {
      id: 'scr_personal_1',
      scope: 'personal',
      ownerId: 'user_1',
      name: '每日汇总',
      description: '汇总指标',
      runtime: 'python',
      executionMode: 'inline',
      concurrencyPolicy: 'queue',
      timeoutSeconds: 300,
      cronEnabled: false,
      version: 1,
      code: 'print("ok")',
      envVars: [],
      createdAt: '2026-12-04T00:00:00Z',
      updatedAt: '2026-12-04T00:00:00Z',
    }
    const createdRepo: ScriptDetail = {
      ...repoScriptDetail,
      id: 'scr_repo_2',
      name: '主干构建',
      branch: 'release',
      concurrencyPolicy: 'cancel_previous',
    }
    const createSpy = vi.spyOn(api, 'createScript')
      .mockResolvedValueOnce({ script: createdInline })
      .mockResolvedValueOnce({ script: createdRepo })
    vi.spyOn(api, 'script').mockImplementation(async (id) => ({
      script: id === 'scr_repo_2' ? createdRepo : createdInline,
      permissions: { canEdit: true, canRun: true },
    }))

    render(<ScriptsWorkspace api={api} active projects={sampleProjects} machines={sampleMachines} />)

    // Viewer project does not show '+' create action; owner project does
    const rail = within(screen.getByRole('complementary', { name: '脚本导航' }))
    expect(rail.getByRole('button', { name: '在项目 核心服务 新建脚本' })).toBeTruthy()
    expect(rail.queryByRole('button', { name: '在项目 只读项目 新建脚本' })).toBeNull()

    // 1. Create personal inline script
    fireEvent.click(rail.getByRole('button', { name: '新建个人脚本' }))
    fireEvent.change(screen.getByLabelText(/^名称/), { target: { value: '每日汇总' } })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
        scope: 'personal',
        name: '每日汇总',
        runtime: 'python',
        execMode: 'inline',
        code: expect.stringContaining('sys.stdin'),
      }))
    })
    expect(await screen.findByRole('heading', { level: 1, name: '每日汇总' })).toBeTruthy()

    // 2. Create project repo CI/CD script with branch & cancel_previous
    fireEvent.click(rail.getByRole('button', { name: '在项目 核心服务 新建脚本' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText(/^名称/), { target: { value: '主干构建' } })
    fireEvent.click(dialog.getByRole('button', { name: /运行方式/ }))
    fireEvent.click(screen.getByRole('option', { name: /在代码仓库中运行/ }))
    fireEvent.change(dialog.getByLabelText(/默认分支/), { target: { value: 'release' } })
    fireEvent.click(dialog.getByRole('button', { name: /重复触发时/ }))
    fireEvent.click(screen.getByRole('option', { name: /停掉旧任务，只跑最新/ }))
    fireEvent.click(dialog.getByRole('button', { name: '创建' }))

    await waitFor(() => {
      expect(createSpy).toHaveBeenLastCalledWith(expect.objectContaining({
        scope: 'project',
        projectId: 'project_1',
        name: '主干构建',
        execMode: 'repo',
        repoBranch: 'release',
        concurrencyPolicy: 'cancel_previous',
      }))
    })
  })

  it.each(['personal', 'project', 'system'] as const)('allows only custom failure sources in the current %s scope', async (scope) => {
    const api = makeApi()
    if (scope === 'system') {
      vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'user_1', name: 'Owner', email: 'owner@example.test', isSiteAdmin: true })
    }
    const projectId = scope === 'project' ? 'project_1' : undefined
    const script: ScriptDetail = { ...repoScriptDetail, scope, projectId, executionMode: 'inline' }
    vi.spyOn(api, 'scripts').mockResolvedValue({ scripts: [] })
    vi.spyOn(api, 'script').mockResolvedValue({ script, permissions: { canEdit: true, canRun: true } })
    const source = {
      scope, projectId, ownerId: scope === 'personal' ? 'user_1' : 'other', kind: 'custom' as const,
      id: 'evsrc_valid', name: '运维通知', description: '', subscriptionCount: 0, eventCount: 0,
      createdAt: script.createdAt, updatedAt: script.updatedAt,
    }
    const list = vi.spyOn(api, 'eventSources').mockResolvedValue({ sources: [
      source,
      { ...source, id: 'evsrc_internal', kind: 'system', name: '内部事件' },
      { ...source, id: 'evsrc_channel', kind: 'channel', name: '入站渠道' },
      { ...source, id: 'evsrc_other', scope: 'personal', ownerId: 'other', projectId: undefined, name: '其他人' },
      { ...source, id: 'evsrc_project', scope: 'project', projectId: 'project_2', name: '其他项目' },
      { ...source, id: 'evsrc_hidden', channelId: 'ch_1', name: '已绑定渠道' },
    ] })
    render(<ScriptsWorkspace api={api} active projects={sampleProjects} focusTarget={{ nonce: 1, projectId, scriptId: script.id }} />)
    fireEvent.click(await screen.findByRole('button', { name: /失败时通知/ }))
    await screen.findByRole('option', { name: /运维通知/ })
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(list.mock.calls.map(([params]) => params)).toEqual([{ scope, projectId }])
  })

  it('edits Cron schedule, cancel_previous concurrency, encrypted env vars, and onFailureSourceId, then saves', async () => {
    const api = makeApi()
    vi.spyOn(api, 'scripts').mockImplementation(async (params) => {
      if (params?.scope === 'project' && params.projectId === 'project_1') return { scripts: [repoScriptSummary] }
      return { scripts: [] }
    })
    vi.spyOn(api, 'eventSources').mockImplementation(async (params) => {
      if (params?.scope === 'project' && params.projectId === 'project_1') {
        return {
          sources: [
            {
              id: 'esrc_ci_alert',
              scope: 'project',
              projectId: 'project_1',
              ownerId: 'user_1',
              name: 'CI 失败告警',
              description: '脚本失败时推送告警',
              kind: 'custom',
              subscriptionCount: 1,
              eventCount: 0,
              createdAt: '2026-12-04T00:00:00Z',
              updatedAt: '2026-12-04T00:00:00Z',
            },
          ],
        }
      }
      return { sources: [] }
    })
    vi.spyOn(api, 'script').mockResolvedValue({
      script: repoScriptDetail,
      permissions: { canEdit: true, canRun: true },
    })
    const updateSpy = vi.spyOn(api, 'updateScript').mockResolvedValue({
      script: {
        ...repoScriptDetail,
        version: 3,
        concurrencyPolicy: 'cancel_previous',
        onFailureSourceId: 'esrc_ci_alert',
        cronEnabled: true,
        cronExpr: '0 9 * * *',
        cronTz: 'Asia/Shanghai',
      },
    })

    render(<ScriptsWorkspace api={api} active projects={sampleProjects} machines={sampleMachines} />)

    const rail = within(screen.getByRole('complementary', { name: '脚本导航' }))
    fireEvent.click(await rail.findByRole('button', { name: 'CI 单元测试' }))

    await screen.findByRole('heading', { level: 1, name: 'CI 单元测试' })

    // Existing secret env var input is password-masked and preserves untouched secret on save
    const secretValInput = screen.getByLabelText('环境变量值 1') as HTMLInputElement
    expect(secretValInput.type).toBe('password')
    expect(secretValInput.placeholder).toContain('已加密保存')

    // Change concurrency policy to cancel_previous
    fireEvent.click(screen.getByRole('button', { name: /重复触发时/ }))
    fireEvent.click(screen.getByRole('option', { name: /停掉旧任务，只跑最新/ }))

    // Bind onFailureSourceId to project Event Source
    fireEvent.click(screen.getByRole('button', { name: /失败时通知/ }))
    fireEvent.click(await screen.findByRole('option', { name: /CI 失败告警/ }))

    // Enable Cron and click preset
    fireEvent.click(screen.getByRole('switch', { name: '开启定时' }))
    fireEvent.click(screen.getByRole('button', { name: /每天 09:00/ }))

    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('scr_ci_1', expect.objectContaining({
        expectedVersion: 2,
        execMode: 'repo',
        repoBranch: 'main',
        concurrencyPolicy: 'cancel_previous',
        onFailureSourceId: 'esrc_ci_alert',
        cronEnabled: true,
        cronExpr: '0 9 * * *',
        cronTz: 'Asia/Shanghai',
        envVars: [
          { name: 'DEPLOY_TOKEN', isSecret: true },
          { name: 'ENV_NAME', value: 'staging', isSecret: false },
        ],
      }))
    })
  })

  it('triggers sample-JSON run, polls afterSeq live logs incrementally, supports cancel and open in split pane', async () => {
    const api = makeApi()
    vi.spyOn(api, 'scripts').mockImplementation(async (params) => {
      if (params?.scope === 'project' && params.projectId === 'project_1') return { scripts: [repoScriptSummary] }
      return { scripts: [] }
    })
    vi.spyOn(api, 'script').mockResolvedValue({
      script: repoScriptDetail,
      permissions: { canEdit: true, canRun: true },
    })

    const activeRun: ScriptRun = {
      id: 'srun_42',
      scriptId: 'scr_ci_1',
      scriptName: 'CI 单元测试',
      status: 'running',
      trigger: 'manual',
      machineId: 'cluster_1',
      machineName: 'K8s 弹性构建池',
      branch: 'main',
      commitSha: 'a1b2c3d4e5f6',
      createdAt: '2026-12-04T02:00:00Z',
    }
    const canceledRun: ScriptRun = {
      ...activeRun,
      status: 'canceled',
      exitCode: 130,
      finishedAt: '2026-12-04T02:00:05Z',
    }

    const runSpy = vi.spyOn(api, 'runScript').mockResolvedValue({ run: activeRun })
    vi.spyOn(api, 'scriptRuns').mockResolvedValue({ runs: [activeRun] })
    const logsSpy = vi.spyOn(api, 'scriptRunLogs')
      .mockResolvedValueOnce({
        run: activeRun,
        chunks: [{ seq: 1, stream: 'stdout', text: 'Step 1: checkout\n' }],
        nextSeq: 1,
      })
      .mockResolvedValueOnce({
        run: activeRun,
        chunks: [{ seq: 2, stream: 'stderr', text: 'Warning: slow test\n' }],
        nextSeq: 2,
      })
      .mockResolvedValue({
        run: canceledRun,
        chunks: [],
        nextSeq: 2,
      })
    const cancelSpy = vi.spyOn(api, 'cancelScriptRun').mockResolvedValue({ run: canceledRun })
    const onOpenInWorkspace = vi.fn()

    render(
      <ScriptsWorkspace
        api={api}
        active
        projects={sampleProjects}
        machines={sampleMachines}
        onOpenRunInWorkspace={onOpenInWorkspace}
      />,
    )

    const rail = within(screen.getByRole('complementary', { name: '脚本导航' }))
    fireEvent.click(await rail.findByRole('button', { name: 'CI 单元测试' }))
    await screen.findByRole('heading', { level: 1, name: 'CI 单元测试' })

    // Open Run modal, enter sample JSON input, and start run
    fireEvent.click(screen.getByRole('button', { name: '运行' }))
    const help = within(screen.getByRole('dialog')).getByRole('button', { name: '查看说明' })
    fireEvent.focus(help)
    expect(await screen.findByText(/标准输入.*FORKSELF_EVENT_FILE/)).toBeTruthy()
    fireEvent.blur(help)
    fireEvent.change(screen.getByLabelText(/传入参数/), { target: { value: '{"dryRun": true}' } })
    fireEvent.click(screen.getByRole('button', { name: '开始运行' }))

    await waitFor(() => {
      expect(runSpy).toHaveBeenCalledWith('scr_ci_1', expect.objectContaining({
        input: { dryRun: true },
        branch: 'main',
        machineId: 'cluster_1',
      }))
    })

    // First chunk appears from afterSeq=0
    expect(await screen.findByText(/Step 1: checkout/)).toBeTruthy()
    expect(logsSpy).toHaveBeenCalledWith('srun_42', 0, expect.anything())

    // Trigger next incremental poll -> afterSeq=1 appends stderr chunk
    fireEvent.click(screen.getByRole('button', { name: '刷新日志' }))
    expect(await screen.findByText(/Warning: slow test/)).toBeTruthy()
    expect(logsSpy.mock.calls.some(([id, seq]) => id === 'srun_42' && seq === 1)).toBe(true)

    // Open in workspace split pane callback
    fireEvent.click(screen.getByRole('button', { name: /分屏查看/ }))
    expect(onOpenInWorkspace).toHaveBeenCalledWith(expect.objectContaining({ id: 'srun_42' }))

    // Cancel running script
    fireEvent.click(screen.getByRole('button', { name: '停止运行' }))
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith('srun_42')
    })
  })

  it('opens { kind: "script-run" } beside a conversation in a WorkspaceCanvas split pane and renders ProjectView quick scripts card', async () => {
    const api = makeApi()
    const run: ScriptRun = {
      id: 'srun_split_1',
      scriptId: 'scr_ci_1',
      scriptName: 'CI 单元测试',
      status: 'succeeded',
      trigger: 'manual',
      machineName: 'Build Node A',
      exitCode: 0,
      durationMs: 2400,
      createdAt: '2026-12-04T02:00:00Z',
    }
    vi.spyOn(api, 'scriptRun').mockResolvedValue({ run })
    vi.spyOn(api, 'scriptRunLogs').mockResolvedValue({
      run,
      chunks: [{ seq: 1, stream: 'stdout', text: 'ALL TESTS PASSED\n' }],
      nextSeq: 1,
    })

    let state = createWorkspaceState()
    state = openResource(state, { kind: 'session', sessionId: 'sess_1' }, 'focused')
    state = openResource(state, { kind: 'script-run', runId: 'srun_split_1', title: 'CI 单元测试' }, 'right')

    const tab = activeWorkspace(state)
    expect(panesOf(tab.root)).toHaveLength(2)
    expect(findScriptRunView(state, 'srun_split_1')).not.toBeNull()

    const { unmount } = render(
      <WorkspaceCanvas
        workspace={tab}
        title={(res) => (res.kind === 'script-run' ? `脚本日志 · ${res.title ?? res.runId}` : '会话')}
        render={(pane, actions, _isSplit, dragHandle) =>
          pane.resource.kind === 'script-run' ? (
            <ScriptRunPane api={api} runId={pane.resource.runId} active leadingAction={dragHandle} actions={actions} />
          ) : (
            <div>Agent 会话面板</div>
          )
        }
        onFocus={vi.fn()}
        onSplit={vi.fn()}
        onClose={vi.fn()}
        onResize={vi.fn()}
      />,
    )

    expect(screen.getByText('Agent 会话面板')).toBeTruthy()
    expect(await screen.findByText(/ALL TESTS PASSED/)).toBeTruthy()
    expect(screen.getByText('脚本日志 · CI 单元测试')).toBeTruthy()
    unmount()

    // ProjectView compact "项目脚本" card with 1-click 运行 and 查看日志
    const onRunProjectScript = vi.fn().mockResolvedValue(run)
    const onOpenScriptLogs = vi.fn()
    render(
      <ProjectView
        project={sampleProjects[0]}
        detailLoading={false}
        detailError={null}
        machines={sampleMachines}
        sessions={[]}
        origin="https://controller.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        projectScripts={[repoScriptSummary]}
        onRunProjectScript={onRunProjectScript}
        onOpenScriptLogs={onOpenScriptLogs}
        onOpenProjectScripts={vi.fn()}
      />,
    )

    const scriptsSection = screen.getByRole('region', { name: '项目脚本' })
    expect(within(scriptsSection).getByText('CI 单元测试')).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(scriptsSection).getByRole('button', { name: '运行脚本 CI 单元测试' }))
    })
    expect(onRunProjectScript).toHaveBeenCalledWith(repoScriptSummary)
    fireEvent.click(within(scriptsSection).getByRole('button', { name: '查看日志 CI 单元测试' }))
    expect(onOpenScriptLogs).toHaveBeenCalledWith(repoScriptSummary)
  })

  it('validates script timeoutSeconds across unified 1..86400 range (accepting 1..9s and rejecting 0 / 86401)', async () => {
    expect(isValidScriptTimeoutSeconds(1)).toBe(true)
    expect(isValidScriptTimeoutSeconds(5)).toBe(true)
    expect(isValidScriptTimeoutSeconds(86400)).toBe(true)
    expect(isValidScriptTimeoutSeconds(0)).toBe(false)
    expect(isValidScriptTimeoutSeconds(-3)).toBe(false)
    expect(isValidScriptTimeoutSeconds(86401)).toBe(false)
    expect(isValidScriptTimeoutSeconds(1.5)).toBe(false)

    const api = makeApi()
    vi.spyOn(api, 'scripts').mockImplementation(async (params) => {
      if (params?.scope === 'project' && params.projectId === 'project_1') return { scripts: [repoScriptSummary] }
      return { scripts: [] }
    })
    vi.spyOn(api, 'eventSources').mockResolvedValue({ sources: [] })
    vi.spyOn(api, 'script').mockResolvedValue({
      script: repoScriptDetail,
      permissions: { canEdit: true, canRun: true },
    })
    const updateSpy = vi.spyOn(api, 'updateScript').mockImplementation(async (_id, input) => ({
      script: { ...repoScriptDetail, timeoutSeconds: input.timeoutSeconds ?? repoScriptDetail.timeoutSeconds, version: repoScriptDetail.version + 1 },
    }))

    render(<ScriptsWorkspace api={api} active projects={sampleProjects} machines={sampleMachines} />)

    const rail = within(screen.getByRole('complementary', { name: '脚本导航' }))
    fireEvent.click(await rail.findByRole('button', { name: 'CI 单元测试' }))
    await screen.findByRole('heading', { level: 1, name: 'CI 单元测试' })

    const timeoutInput = screen.getByLabelText('超时限制（秒）') as HTMLInputElement
    expect(timeoutInput.min).toBe('1')
    expect(timeoutInput.max).toBe('86400')

    // Rejects 0 seconds
    fireEvent.change(timeoutInput, { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText(/超时时间须为 1 至 86400 之间的整数秒/)).toBeTruthy()
    expect(updateSpy).not.toHaveBeenCalled()

    // Rejects 86401 seconds
    fireEvent.change(timeoutInput, { target: { value: '86401' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText(/超时时间须为 1 至 86400 之间的整数秒/)).toBeTruthy()
    expect(updateSpy).not.toHaveBeenCalled()

    // Accepts 5 seconds (1..9s range previously rejected)
    fireEvent.change(timeoutInput, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('scr_ci_1', expect.objectContaining({ timeoutSeconds: 5 }))
    })
  })

  it('drains all remaining paginated log pages automatically when ScriptRun reaches a terminal state', async () => {
    const api = makeApi()
    const terminalRun: ScriptRun = {
      id: 'srun_multi_page',
      scriptId: 'scr_ci_1',
      scriptName: 'CI 单元测试',
      status: 'succeeded',
      trigger: 'manual',
      exitCode: 0,
      durationMs: 4200,
      createdAt: '2026-12-04T02:00:00Z',
    }
    const afterSeqs: number[] = []
    vi.spyOn(api, 'scriptRunLogs').mockImplementation(async (_runId, afterSeq = 0) => {
      afterSeqs.push(afterSeq)
      if (afterSeq === 0) {
        return {
          run: terminalRun,
          chunks: [
            { seq: 1, stream: 'stdout', text: 'PAGE-1-START\n' },
            { seq: 256, stream: 'stdout', text: 'PAGE-1-END\n' },
          ],
          nextSeq: 256,
        }
      }
      if (afterSeq === 256) {
        return {
          run: terminalRun,
          chunks: [
            { seq: 257, stream: 'stdout', text: 'PAGE-2-MID\n' },
            { seq: 512, stream: 'stderr', text: 'PAGE-2-WARN\n' },
          ],
          nextSeq: 512,
        }
      }
      if (afterSeq === 512) {
        return {
          run: terminalRun,
          chunks: [{ seq: 600, stream: 'stdout', text: 'PAGE-3-FINAL\n' }],
          nextSeq: 600,
        }
      }
      return { run: terminalRun, chunks: [], nextSeq: 600 }
    })

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    render(
      <ToastProvider>
        <ScriptRunLogViewer api={api} run={terminalRun} active />
      </ToastProvider>,
    )

    // Drains all 3 content pages + trailing empty page sequentially without user intervention
    expect(await screen.findByText(/PAGE-3-FINAL/)).toBeTruthy()
    await waitFor(() => {
      expect(afterSeqs).toEqual([0, 256, 512, 600])
    })

    const logEl = screen.getByRole('log')
    expect(logEl.textContent).toBe('PAGE-1-START\nPAGE-1-END\nPAGE-2-MID\nPAGE-2-WARN\nPAGE-3-FINAL\n')

    // Copy logs copies the complete concatenated multi-page output
    fireEvent.click(screen.getByRole('button', { name: '复制日志' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('PAGE-1-START\nPAGE-1-END\nPAGE-2-MID\nPAGE-2-WARN\nPAGE-3-FINAL\n')
    })
  })

  it('matches EntityID boundaries for script metrics', () => {
    expect(isValidScriptCaseMetric('_'.repeat(128))).toBe(true)
    for (const invalid of ['.', '..', 'x'.repeat(129), 'a/b', '中文']) {
      expect(isValidScriptCaseMetric(invalid)).toBe(false)
    }
  })

  it('configures script casePurpose and caseMetrics with validation, chip editing, and purpose badges', async () => {
    const api = makeApi()
    const enabledSummary: ScriptSummary = {
      ...repoScriptSummary,
      casePurpose: 'read_only',
      caseMetrics: ['exit_ok'],
    }
    const enabledDetail: ScriptDetail = {
      ...repoScriptDetail,
      casePurpose: 'read_only',
      caseMetrics: ['exit_ok'],
    }
    vi.spyOn(api, 'scripts').mockImplementation(async (params) => {
      if (params?.scope === 'project' && params.projectId === 'project_1') return { scripts: [enabledSummary] }
      return { scripts: [] }
    })
    vi.spyOn(api, 'eventSources').mockResolvedValue({ sources: [] })
    vi.spyOn(api, 'script').mockResolvedValue({
      script: enabledDetail,
      permissions: { canEdit: true, canRun: true },
    })
    const updateSpy = vi.spyOn(api, 'updateScript').mockResolvedValue({
      script: {
        ...enabledDetail,
        version: 3,
        casePurpose: 'isolated_write',
        caseMetrics: ['latency_ms', 'pass.rate'],
      },
    })

    render(<ScriptsWorkspace api={api} active projects={sampleProjects} machines={sampleMachines} />)

    const rail = within(screen.getByRole('complementary', { name: '脚本导航' }))
    expect(await rail.findByText('只读')).toBeTruthy()
    fireEvent.click(rail.getByRole('button', { name: /CI 单元测试/ }))

    expect(await screen.findByRole('heading', { level: 1, name: 'CI 单元测试' })).toBeTruthy()
    expect(screen.getAllByText('自动化 · 只读验收').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('exit_ok')).toBeTruthy()

    // Switch purpose to isolated_write
    fireEvent.click(screen.getByRole('button', { name: /自动化用途/ }))
    fireEvent.click(screen.getByRole('option', { name: /隔离工作树写入/ }))

    // Reject invalid metric format
    const metricInput = screen.getByLabelText(/可信指标白名单/)
    fireEvent.change(metricInput, { target: { value: '_invalid metric' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    expect(screen.getByText(/格式无效/)).toBeTruthy()

    const names = Array.from({ length: 32 }, (_, i) => `_m${i}`)
    fireEvent.change(metricInput, { target: { value: names.join(',') } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    expect(screen.getByText(/最多可配置 32/)).toBeTruthy()

    // Remove old chip and add valid comma-separated metrics
    fireEvent.click(screen.getByRole('button', { name: '移除指标 exit_ok' }))
    fireEvent.change(metricInput, { target: { value: 'latency_ms, pass.rate, latency_ms' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    expect(screen.getByText('latency_ms')).toBeTruthy()
    expect(screen.getByText('pass.rate')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        'scr_ci_1',
        expect.objectContaining({
          casePurpose: 'isolated_write',
          caseMetrics: ['latency_ms', 'pass.rate'],
        }),
      )
    })
  })
})
