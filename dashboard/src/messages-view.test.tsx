import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatusDot } from './messages-icons'
import { PlatformApi } from './api'
import { EmailActionConfirmView } from './email-action-confirm-view'
import { InformationWorkspace } from './memory-workspace'
import { parseMessageInteraction, parseMessageRoute } from './message-contract'
import type {
  EventDelivery,
  EventSource,
  EventTraceResponse,
  IdentityBinding,
  LegacyTopologyEdge,
  MessageBatchRun,
  MessageChannel,
  MessageInteraction,
  MessageRoute,
  MessageSelection,
  MessageWorkItem,
  PlatformEvent,
} from './message-contract'
import { MessagesView } from './messages-view'
import type { ScriptSummary } from './script-contract'
import type { TableSummary } from './table-contract'
import type { Machine, Project, ResidentAgent, Session } from './types'

const sampleProjects: Project[] = [
  {
    id: 'project_1',
    name: '核心服务',
    ownerId: 'user_1',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
    myRole: 'owner',
  },
  {
    id: 'project_2',
    name: '只读项目',
    ownerId: 'user_other',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
    myRole: 'viewer',
  },
]

const sampleSessions: Session[] = [
  {
    id: 'sess_ops_1',
    title: '值班排障助手',
    cwd: '/workspace/core',
    machineId: 'machine_1',
    harnessId: 'codex',
    status: 'idle',
    capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: true },
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
  },
]

const sampleScripts: ScriptSummary[] = [
  {
    id: 'scr_notify_1',
    scope: 'project',
    projectId: 'project_1',
    ownerId: 'user_1',
    name: '告警归因脚本',
    description: '拉取日志并归类',
    runtime: 'python',
    executionMode: 'inline',
    concurrencyPolicy: 'queue',
    timeoutSeconds: 300,
    cronEnabled: false,
    version: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
  },
]

const ordersTable: TableSummary = {
  id: 'tbl_orders',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '客户工单表',
  description: '追踪客户告警工单',
  primaryColId: 'col_title',
  schemaVersion: 1,
  revision: 3,
  rowEstimate: 12,
  columns: [
    { id: 'col_title', name: '工单标题', type: 'primary_text', ord: 0, unique: false, config: {} },
    { id: 'col_ticket_no', name: '工单号', type: 'text', ord: 1, unique: true, config: {} },
    { id: 'col_status', name: '执行状态', type: 'text', ord: 2, unique: false, config: {} },
    { id: 'col_output', name: '执行输出', type: 'text', ord: 3, unique: false, config: {} },
    { id: 'col_error', name: '错误信息', type: 'text', ord: 4, unique: false, config: {} },
    {
      id: 'col_customer',
      name: '关联客户',
      type: 'relation',
      ord: 5,
      unique: false,
      config: { targetTableId: 'tbl_customers' },
    },
  ],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T00:00:00Z',
}

const sampleSource: EventSource = {
  id: 'esrc_ci_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '生产构建事件流',
  description: '汇聚 CI/CD 失败与外部监控告警',
  kind: 'custom',
  subscriptionCount: 1,
  eventCount: 2,
  createdAt: '2026-12-04T00:00:00Z',
  updatedAt: '2026-12-04T00:00:00Z',
}

const webhookChannel: MessageChannel = {
  id: 'ch_webhook_1',
  scope: 'personal',
  ownerId: 'user_1',
  name: 'GitHub Webhook',
  description: '接收仓库 push 与 workflow 事件',
  provider: 'webhook',
  inboundEnabled: true,
  outboundEnabled: true,
  capabilities: { receive: true, send: true, cardCallback: false, updateCard: false },
  exclusiveInbound: false,
  status: 'connected',
  connected: true,
  webhookPath: '/api/v1/hooks/ch_webhook_1',
  config: {
    hasSecret: true,
    webhookUrl: 'https://hooks.example.test/ops',
  },
  lastReceivedAt: '2026-12-04T03:00:00Z',
  version: 2,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T03:00:00Z',
}

const feishuChannel: MessageChannel = {
  id: 'ch_feishu_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '研发群飞书机器人',
  description: '通过长连接接收指令并播报告警',
  provider: 'feishu',
  inboundEnabled: true,
  outboundEnabled: true,
  capabilities: { receive: true, send: true, cardCallback: true, updateCard: true },
  exclusiveInbound: true,
  status: 'connected',
  connected: true,
  config: {
    streamMode: true,
    appId: 'cli_a1b2c3d4',
    hasAppSecret: true,
    defaultTo: 'ou_oncall',
  },
  lastReceivedAt: '2026-12-04T03:30:00Z',
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T03:30:00Z',
}

const dingtalkChannel: MessageChannel = {
  id: 'ch_dingtalk_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '值班钉钉机器人',
  description: '钉钉 Stream 监听',
  provider: 'dingtalk',
  inboundEnabled: true,
  outboundEnabled: false,
  status: 'error',
  connected: false,
  lastError: '鉴权失败：AppSecret 已过期',
  config: {
    streamMode: true,
    appId: 'ding_app_01',
    hasAppSecret: true,
  },
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-04T03:30:00Z',
}

const sampleRoute: MessageRoute = {
  id: 'route_approval_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '核心审批多端路由',
  description: '会话审批先入站内待处理，30秒后同步飞书卡片',
  deliveryClass: 'interaction',
  enabled: true,
  policy: {
    consumeMode: 'any',
    delayExternalSeconds: 30,
    onTimeout: 'keep_waiting',
  },
  version: 1,
  sources: [
    {
      id: 'rsrc_1',
      routeId: 'route_approval_1',
      sourceKind: 'project_sessions',
      sourceRef: 'project_1',
      sourceName: '核心服务全部会话',
      emitterMode: 'lifecycle',
      eventTypes: ['session.permission.requested'],
      createdAt: '2026-12-06T00:00:00Z',
    },
  ],
  targets: [
    {
      id: 'rtgt_1',
      routeId: 'route_approval_1',
      targetKind: 'in_app',
      targetId: 'user_1',
      targetName: '我（站内待处理）',
      enabled: true,
      status: 'active',
      createdAt: '2026-12-06T00:00:00Z',
      updatedAt: '2026-12-06T00:00:00Z',
    },
    {
      id: 'rtgt_2',
      routeId: 'route_approval_1',
      targetKind: 'channel',
      targetId: 'ch_feishu_1',
      targetName: '研发群飞书机器人',
      enabled: true,
      status: 'active',
      to: 'ou_alice',
      createdAt: '2026-12-06T00:00:00Z',
      updatedAt: '2026-12-06T00:00:00Z',
    },
  ],
  createdAt: '2026-12-06T00:00:00Z',
  updatedAt: '2026-12-06T00:00:00Z',
}

const sampleLegacyEdge: LegacyTopologyEdge = {
  subscriptionId: 'sub_legacy_1',
  sourceId: 'esrc_ci_1',
  sourceName: '生产构建事件流',
  targetKind: 'table',
  targetId: 'tbl_orders',
  targetName: '客户工单表',
  enabled: true,
  status: 'active',
}

const sampleInteraction: MessageInteraction = {
  id: 'intr_perm_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  subjectKind: 'session',
  subjectId: 'sess_ops_1',
  subjectName: '值班排障助手',
  requestRef: 'perm_req_1',
  title: '允许执行部署命令吗？',
  summary: '值班排障助手请求执行 kubectl apply -f prod.yaml',
  details: { command: 'kubectl apply -f prod.yaml', cwd: '/workspace/core' },
  options: [
    { id: 'allow_once', name: '允许本次', kind: 'allow_once', externalAllowed: true },
    { id: 'allow_always', name: '始终允许', kind: 'allow_always', externalAllowed: false },
    { id: 'deny', name: '拒绝', kind: 'reject_once', externalAllowed: true },
  ],
  status: 'open',
  version: 1,
  canRespond: true,
  expiresAt: null,
  createdAt: '2026-12-06T01:00:00Z',
  updatedAt: '2026-12-06T01:00:00Z',
}

const sampleRun: MessageBatchRun = {
  id: 'mrun_1',
  scope: 'project',
  projectId: 'project_1',
  ownerId: 'user_1',
  name: '回归用例批量测试',
  sourceKind: 'table_view',
  sourceRef: 'tbl_orders',
  sourceName: '客户工单表',
  targetKind: 'script',
  targetId: 'scr_notify_1',
  targetName: '告警归因脚本',
  status: 'running',
  maxConcurrency: 5,
  totalItems: 10,
  pendingItems: 3,
  runningItems: 2,
  succeededItems: 4,
  failedItems: 1,
  conflictItems: 0,
  canceledItems: 0,
  writebackConfig: {
    enabled: true,
    statusColumnId: 'col_status',
    outputColumnId: 'col_output',
    errorColumnId: 'col_error',
  },
  createdAt: '2026-12-06T02:00:00Z',
  updatedAt: '2026-12-06T02:01:00Z',
  finishedAt: null,
}

const sampleWorkItems: MessageWorkItem[] = [
  {
    id: 'wi_1',
    runId: 'mrun_1',
    itemKey: 'TICKET-101',
    status: 'succeeded',
    attempts: 1,
    outputSummary: '诊断完成：Redis 内存正常',
    writebackStatus: 'succeeded',
    createdAt: '2026-12-06T02:00:01Z',
    updatedAt: '2026-12-06T02:00:10Z',
  },
  {
    id: 'wi_2',
    runId: 'mrun_1',
    itemKey: 'TICKET-102',
    status: 'failed',
    attempts: 2,
    writebackStatus: 'conflict',
    lastError: '脚本退出码 1：上游接口超时',
    createdAt: '2026-12-06T02:00:01Z',
    updatedAt: '2026-12-06T02:00:25Z',
  },
]

function makeApi(options: { isSiteAdmin?: boolean } = {}): PlatformApi {
  const api = new PlatformApi('https://controller.example')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({
    id: 'user_1',
    name: 'Owner',
    email: 'owner@example.test',
    ...(options.isSiteAdmin ? { isSiteAdmin: true } : {}),
  })
  return api
}

function stubEmptyDefaults(api: PlatformApi) {
  vi.spyOn(api, 'eventSources').mockResolvedValue({ sources: [] })
  vi.spyOn(api, 'channels').mockResolvedValue({ channels: [] })
  vi.spyOn(api, 'scripts').mockResolvedValue({ scripts: [] })
  vi.spyOn(api, 'listMessageRoutes').mockResolvedValue({ routes: [] })
  vi.spyOn(api, 'getMessageTopology').mockResolvedValue({ routes: [], legacyEdges: [] })
  vi.spyOn(api, 'listMessageRuns').mockResolvedValue({ runs: [] })
  vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({ openCount: 0, interactions: [] })
  vi.spyOn(api, 'listIdentityBindings').mockResolvedValue({ bindings: [] })
  vi.spyOn(api, 'listChannelSends').mockResolvedValue({ sends: [] })
}

it('labels status dots without exposing a tooltip title', () => {
  render(<StatusDot tone="online" label="已启用" />)
  expect(screen.getByLabelText('已启用').hasAttribute('title')).toBe(false)
})

beforeEach(() => {
  window.history.replaceState(null, '', '/')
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

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Unified Message Flow (M1 + M2 + M3)', () => {
  it('offers opt-in replies only for conversations', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    render(<MessagesView api={api} active selection={{ view: 'routes' }} projects={sampleProjects} />)
    fireEvent.mouseDown(await screen.findByRole('tab', { name: '双向会话' }), { button: 0 })
    const toggle = screen.getByRole('switch', { name: '自动引用回复' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.mouseDown(screen.getByRole('tab', { name: '交互审批' }), { button: 0 })
    expect(screen.queryByText('自动引用回复')).toBeNull()
  })

  it('preserves ordinary project delays and hides them for dynamic Case handoffs', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    render(<MessagesView api={api} active selection={{ view: 'routes' }} projects={sampleProjects} />)
    fireEvent.click(await screen.findByRole('button', { name: /归属空间/ }))
    fireEvent.click(screen.getByRole('option', { name: /项目 · 核心服务/ }))
    fireEvent.mouseDown(screen.getByRole('tab', { name: '交互审批' }), { button: 0 })
    const seconds = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value
    expect(seconds('指定会话延迟（秒）')).toBe('60')
    expect(seconds('外部渠道延迟（秒）')).toBe('180')
    expect(screen.queryByRole('option', { name: '我的 Case 待处理' })).toBeNull()
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'project_coordinator' } })
    expect(screen.queryByLabelText('目标 1 实例')).toBeNull()
    expect(screen.getByText(/仅由已指定的项目总控接手/)).toBeTruthy()
    expect(screen.queryByText(/按需启动独立总控/)).toBeNull()
    expect(screen.queryByLabelText('指定会话延迟（秒）')).toBeNull()
    expect(screen.queryByLabelText('外部渠道延迟（秒）')).toBeNull()
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'in_app' } })
    fireEvent.change(screen.getByLabelText('指定会话延迟（秒）'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('外部渠道延迟（秒）'), { target: { value: '0' } })
    fireEvent.mouseDown(screen.getByRole('tab', { name: '通知推送' }), { button: 0 })
    fireEvent.mouseDown(screen.getByRole('tab', { name: '交互审批' }), { button: 0 })
    expect(seconds('指定会话延迟（秒）')).toBe('0')
    expect(seconds('外部渠道延迟（秒）')).toBe('0')
  })

  it('prefills a personal guardian notification without an external target', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    render(<MessagesView api={api} active selection={{ view: 'routes' }} projects={sampleProjects} />)
    fireEvent.click(await screen.findByRole('button', { name: '使用守护订阅模板' }))
    expect((screen.getByLabelText('消息源 1 类型') as HTMLSelectElement).value).toBe('personal_health')
    expect((screen.getByLabelText('目标 1 类型') as HTMLSelectElement).value).toBe('resident_agent')
  })

  it('offers a failure and timeout preset for same-scope scripts without locking the event filter', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const mine: ScriptSummary = { ...sampleScripts[0], scope: 'personal', projectId: undefined, id: 'scr_check', name: '巡检' }
    vi.mocked(api.scripts).mockImplementation(async (p) => ({
      scripts: p?.scope === 'personal' ? [mine, { ...mine, id: 'scr_other', ownerId: 'other' }] : sampleScripts,
    }))
    const create = vi.spyOn(api, 'createMessageRoute').mockResolvedValue({ route: sampleRoute })
    render(<MessagesView api={api} active selection={{ view: 'routes' }} projects={sampleProjects} />)
    fireEvent.change(await screen.findByLabelText('路由名称'), { target: { value: '巡检异常' } })
    fireEvent.change(screen.getByLabelText('消息源 1 类型'), { target: { value: 'script' } })
    const options = screen.getByLabelText('消息源 1 实例') as HTMLSelectElement
    await waitFor(() => expect(Array.from(options.options, (o) => o.value)).toEqual(['', mine.id]))
    fireEvent.change(options, { target: { value: mine.id } })
    const events = screen.getByLabelText('消息源 1 事件类型过滤') as HTMLInputElement
    expect(events.value).toBe('')
    const preset = screen.getByRole('button', { name: '失败和超时' })
    fireEvent.click(preset)
    expect(events.value).toBe('script.run.failed, script.run.timed_out')
    fireEvent.change(events, { target: { value: 'script.run.failed' } })
    expect(events.value).toBe('script.run.failed')
    fireEvent.click(preset)
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0][0].sources).toEqual([{
      sourceKind: 'script', sourceRef: mine.id, emitterMode: 'lifecycle',
      eventTypes: ['script.run.failed', 'script.run.timed_out'],
    }])
  })

  it('keeps empty script filters on existing batch routes when saving', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const route: MessageRoute = {
      ...sampleRoute, deliveryClass: 'notification',
      sources: [{ ...sampleRoute.sources[0], sourceKind: 'script', sourceRef: sampleScripts[0].id, eventTypes: [] }],
    }
    vi.mocked(api.getMessageTopology).mockImplementation(async (p) => ({
      routes: p?.projectId === 'project_1' ? [route] : [], legacyEdges: [],
    }))
    vi.mocked(api.scripts).mockResolvedValue({ scripts: sampleScripts })
    const update = vi.spyOn(api, 'updateMessageRoute').mockResolvedValue({ route })
    render(<MessagesView api={api} active selection={{ view: 'routes', routeId: route.id }} projects={sampleProjects} />)
    await screen.findByText('事件类型留空时仅接收批量运行结果。')
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1].sources[0]).toEqual({
      sourceKind: 'script', sourceRef: sampleScripts[0].id, emitterMode: 'lifecycle',
    })
  })

  it('requires an explicit personal channel for my Case reminders across current and future projects', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const other = { ...webhookChannel, id: 'ch_other', ownerId: 'user_other', name: '其他用户的渠道' }
    vi.spyOn(api, 'channels').mockImplementation(async (p) => ({
      channels: p?.scope === 'personal' ? [webhookChannel, other] : [feishuChannel],
    }))
    const create = vi.spyOn(api, 'createMessageRoute').mockResolvedValue({ route: sampleRoute })
    render(<MessagesView api={api} active selection={{ view: 'routes' }} projects={sampleProjects} />)
    fireEvent.change(await screen.findByLabelText(/路由名称/), { target: { value: '仅本人 Case 提醒' } })
    const sources = within(screen.getByLabelText('消息源 1 类型'))
    expect(sources.queryByRole('option', { name: '我的 Case 待处理' })).toBeNull()
    fireEvent.mouseDown(screen.getByRole('tab', { name: '交互审批' }), { button: 0 })
    expect(sources.getByRole('option', { name: '我的 Case 待处理' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('消息源 1 类型'), { target: { value: 'my_case_interactions' } })
    expect(screen.getByText(/本人发起的项目 Case.*以后创建的项目/)).toBeTruthy()
    expect(screen.queryByLabelText('消息源 1 实例')).toBeNull()
    expect(screen.queryByLabelText('消息源 1 标识')).toBeNull()
    expect((screen.getByLabelText('消息源 1 发射模式') as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByLabelText('外部渠道延迟（秒）') as HTMLInputElement).value).toBe('3')
    expect(screen.queryByLabelText('指定会话延迟（秒）')).toBeNull()
    expect(screen.queryByLabelText('重复告警冷却（秒）')).toBeNull()
    expect(screen.queryByText(/超时处理/)).toBeNull()
    expect(screen.getByText(/仅对权限请求和直接向本人提出的问题生效.*转交本人后立即通知/)).toBeTruthy()
    expect((screen.getByRole('tab', { name: '通知推送' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(screen.getByLabelText('目标 1 类型')).getAllByRole('option')).toHaveLength(1)
    const channel = await screen.findByLabelText('目标 1 实例') as HTMLSelectElement
    expect(Array.from(channel.options, (o) => o.value)).toEqual(['', webhookChannel.id])
    expect(channel.value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))
    expect(screen.getByText(/只能发送到本人的个人渠道/)).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
    fireEvent.change(channel, { target: { value: webhookChannel.id } })
    const events = screen.getByLabelText('消息源 1 事件类型过滤')
    fireEvent.change(events, { target: { value: 'session.failed' } })
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))
    expect(screen.getByText(/只支持 agent.question 和 session.permission.requested/)).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
    fireEvent.change(events, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0][0]).toMatchObject({
      scope: 'personal', deliveryClass: 'interaction', policy: { delayExternalSeconds: 3 },
      sources: [{ sourceKind: 'my_case_interactions', sourceRef: 'self', emitterMode: 'lifecycle' }],
      targets: [{ targetKind: 'channel', targetId: webhookChannel.id }],
    })
  })

  it.each([false, true])('keeps personal session sources with empty refs and explicit delays (includes Cases: %s)', async (withCases) => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const sources = [
      { sourceKind: 'project_sessions', sourceRef: '', emitterMode: 'lifecycle', eventTypes: ['session.permission.requested'] },
    ]
    if (withCases) sources.push({ sourceKind: 'my_case_interactions', sourceRef: 'self', emitterMode: 'lifecycle', eventTypes: ['agent.question'] })
    const route = parseMessageRoute({
      ...sampleRoute, scope: 'personal', projectId: '', sources, policy: { delayExternalSeconds: 3 },
      targets: [{ ...sampleRoute.targets[1], targetId: webhookChannel.id, to: 'original' }],
    })
    vi.spyOn(api, 'channels').mockResolvedValue({ channels: [webhookChannel] })
    vi.spyOn(api, 'getMessageTopology').mockResolvedValue({ routes: [route], legacyEdges: [] })
    const update = vi.spyOn(api, 'updateMessageRoute').mockResolvedValue({ route })
    render(<MessagesView api={api} active selection={{ view: 'routes', routeId: route.id }} projects={[]} />)
    await screen.findByText('仅接收个人会话的消息。')
    const selected = (idx: number) => (screen.getByLabelText(`消息源 ${idx} 类型`) as HTMLSelectElement).selectedOptions[0].text
    expect(selected(1)).toBe('个人全部会话')
    if (withCases) expect(selected(2)).toBe('我的 Case 待处理')
    expect(screen.queryByLabelText('消息源 1 标识')).toBeNull()
    expect((screen.getByLabelText('外部渠道延迟（秒）') as HTMLInputElement).value).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({
      sources, policy: { delayExternalSeconds: 3 },
      targets: [{ id: sampleRoute.targets[1].id, targetId: webhookChannel.id, to: 'original' }],
    })
  })

  it('explains handoff without timers and links to the personal Case channel from the default project route', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const id = 'route_case_default_project_1'
    const onSelect = vi.fn()
    const personal = parseMessageRoute({
      ...sampleRoute, id: 'personal_case', scope: 'personal', projectId: '', policy: { delayExternalSeconds: 3 },
      sources: [{ sourceKind: 'my_case_interactions', sourceRef: 'self', emitterMode: 'lifecycle' }],
      targets: [{ ...sampleRoute.targets[1], targetId: webhookChannel.id }],
    })
    const route: MessageRoute = {
      ...sampleRoute,
      id,
      name: '自定义总控提醒名称',
      policy: { delaySessionSeconds: 60, delayExternalSeconds: 180 },
      targets: [
        { ...sampleRoute.targets[0], routeId: id, targetKind: 'project_coordinator', targetId: 'project_1' },
        { ...sampleRoute.targets[1], routeId: id },
      ],
    }
    vi.spyOn(api, 'channels').mockImplementation(async (p) => ({ channels: p?.scope === 'personal' ? [webhookChannel] : [feishuChannel] }))
    vi.spyOn(api, 'getMessageTopology').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { routes: [route], legacyEdges: [] } : { routes: p?.scope === 'personal' ? [personal] : [], legacyEdges: [] },
    )
    const update = vi.spyOn(api, 'updateMessageRoute').mockResolvedValue({ route })
    render(<MessagesView api={api} active selection={{ view: 'routes', routeId: id }} projects={sampleProjects} onSelect={onSelect} />)
    expect(await screen.findByText(/项目所有者的 Case.*按需启动独立总控/)).toBeTruthy()
    expect(screen.getByText(/主动上报或无法接手.*不设时限.*不催办/)).toBeTruthy()
    expect(screen.getByText(/权限请求由本人审批.*不能代批/)).toBeTruthy()
    expect(screen.queryByRole('spinbutton')).toBeNull()
    expect(screen.queryByText(/超时处理/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /查看个人渠道.*GitHub Webhook/ }))
    expect(onSelect).toHaveBeenCalledWith({ view: 'channels', channelId: webhookChannel.id })
    expect(within(screen.getByLabelText('目标消费端配置')).getByText(/已暂停时不另启会话/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'case_owner' } })
    expect(screen.queryByText(/按需启动独立总控/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1].policy?.delaySessionSeconds ?? 0).toBe(0)
    expect(update.mock.calls[0][1].policy?.delayExternalSeconds).toBe(0)
  })

  it('routes project interactions to the current Case owner with independent reminder delays', async () => {
    const api = makeApi({ isSiteAdmin: false })
    stubEmptyDefaults(api)
    const filter = { equals: { 'payload.caseInteraction': 'true' } }
    const route = { ...sampleRoute, sources: [{ ...sampleRoute.sources[0], filter }] }
    vi.spyOn(api, 'getMessageTopology').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { routes: [route], legacyEdges: [] } : { routes: [], legacyEdges: [] },
    )
    const update = vi.spyOn(api, 'updateMessageRoute').mockResolvedValue({ route: sampleRoute })
    render(<MessagesView api={api} active selection={{ view: 'routes', routeId: sampleRoute.id }} projects={sampleProjects} />)
    await screen.findByRole('heading', { level: 1, name: sampleRoute.name })
    expect(screen.getByText('仅接收 Case 内的交互请求')).toBeTruthy()
    expect((screen.getByLabelText('指定会话延迟（秒）') as HTMLInputElement).value).toBe('0')
    expect((screen.getByLabelText('外部渠道延迟（秒）') as HTMLInputElement).value).toBe('30')
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'case_owner' } })
    expect(screen.queryByLabelText('目标 1 实例')).toBeNull()
    fireEvent.change(screen.getByLabelText('指定会话延迟（秒）'), { target: { value: '60' } })
    fireEvent.change(screen.getByLabelText('外部渠道延迟（秒）'), { target: { value: '180' } })
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const payload = update.mock.calls[0][1]
    expect(payload.sources[0].filter).toEqual(filter)
    expect(payload.policy).toMatchObject({ delaySessionSeconds: 60, delayExternalSeconds: 180 })
    expect(payload.targets[0]).toMatchObject({ targetKind: 'case_owner', targetId: 'project_1' })
  })

  it('renders full tree navigation under 消息: root=Overview, 待处理 badge, 收发渠道 parent=Create vs leaf=Single Channel (no nested list)', async () => {
    const api = makeApi()
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({
      scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 }],
      limits: { maxContentBytes: 65536, maxItemsPerScope: 100, maxTotalItems: 1000, maxHistoryPerItem: 10, maxTokensPerUser: 10 },
    })
    vi.spyOn(api, 'memoryItems').mockResolvedValue({ items: [], total: 0, hasMore: false })
    vi.spyOn(api, 'tables').mockResolvedValue({ tables: [ordersTable] })
    vi.spyOn(api, 'scripts').mockResolvedValue({ scripts: sampleScripts })
    vi.spyOn(api, 'eventSources').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { sources: [sampleSource] } : { sources: [] },
    )
    vi.spyOn(api, 'channels').mockImplementation(async (p) => {
      if (p?.scope === 'personal') return { channels: [webhookChannel] }
      if (p?.projectId === 'project_1') return { channels: [feishuChannel, dingtalkChannel] }
      return { channels: [] }
    })
    vi.spyOn(api, 'listMessageRoutes').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { routes: [sampleRoute] } : { routes: [] },
    )
    vi.spyOn(api, 'getMessageTopology').mockImplementation(async (p) =>
      p?.projectId === 'project_1'
        ? { routes: [sampleRoute], legacyEdges: [sampleLegacyEdge] }
        : { routes: [], legacyEdges: [] },
    )
    vi.spyOn(api, 'listMessageRuns').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { runs: [sampleRun] } : { runs: [] },
    )
    vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({
      openCount: 2,
      interactions: [sampleInteraction],
    })
    vi.spyOn(api, 'listIdentityBindings').mockResolvedValue({ bindings: [] })
    vi.spyOn(api, 'listChannelSends').mockResolvedValue({ sends: [] })

    render(<InformationWorkspace api={api} active projects={sampleProjects} sessions={sampleSessions} />)

    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))

    // Pending badge, route leaf, source leaf, channel leaves, run leaf all appear in left NavTree
    expect(await rail.findByLabelText('2 项待处理')).toBeTruthy()
    expect(await rail.findByRole('button', { name: /核心审批多端路由/ })).toBeTruthy()
    expect(await rail.findByRole('button', { name: /生产构建事件流/ })).toBeTruthy()
    expect(await rail.findByRole('button', { name: /研发群飞书机器人/ })).toBeTruthy()
    expect(await rail.findByRole('button', { name: /值班钉钉机器人/ })).toBeTruthy()
    expect(await rail.findByRole('button', { name: /回归用例批量测试/ })).toBeTruthy()

    // 1. Click 消息 root -> Overview with 3-column flow graph and pending banner
    fireEvent.click(rail.getByRole('button', { name: '消息' }))
    expect(await screen.findByRole('heading', { level: 1, name: '消息流向全景' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '消息流向全景图' })).toBeTruthy()
    expect(window.location.search).toContain('msgView=overview')

    // 2. Click 收发渠道 parent node -> Create New Channel page + status overview (NO nested selector listbox!)
    fireEvent.click(rail.getByRole('button', { name: /^收发渠道/ }))
    expect(await screen.findByRole('heading', { level: 1, name: '收发渠道' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '新建收发渠道' })).toBeTruthy()
    expect(screen.queryByRole('listbox', { name: '选择收发渠道' })).toBeNull()
    expect(window.location.search).toContain('msgView=channels')
    expect(window.location.search).not.toContain('channelId=')

    // 3. Click a channel leaf -> Full single-channel detail page with reverse-bound routes & URL deep link
    fireEvent.click(rail.getByRole('button', { name: /研发群飞书机器人/ }))
    expect(await screen.findByRole('heading', { level: 1, name: '研发群飞书机器人' })).toBeTruthy()
    expect(screen.queryByRole('listbox', { name: '选择收发渠道' })).toBeNull()
    // Bound route reverse view shows 核心审批多端路由
    const boundRoutesSection = screen.getByLabelText('绑定了该渠道的路由')
    expect(within(boundRoutesSection).getByText('核心审批多端路由')).toBeTruthy()
    expect(window.location.search).toContain('channelId=ch_feishu_1')
  })

  it('P0-3 & P1-8: never writes read-only capabilities=false back when filling credentials, shows send history, Feishu challenge for users, and manual binding only for site admins', async () => {
    // 1. Normal user on a newly created credential-less Feishu channel (capabilities all false)
    const unconfiguredFeishu: MessageChannel = {
      ...feishuChannel,
      id: 'ch_feishu_new',
      name: '新建飞书渠道',
      capabilities: { receive: false, send: false, cardCallback: false, updateCard: false },
      config: { streamMode: true },
      status: 'idle',
      connected: false,
      version: 1,
    }
    const api = makeApi({ isSiteAdmin: false })
    stubEmptyDefaults(api)
    vi.spyOn(api, 'channels').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { channels: [unconfiguredFeishu, dingtalkChannel] } : { channels: [] },
    )
    vi.spyOn(api, 'listChannelSends').mockResolvedValue({
      sends: [
        {
          id: 'send_hist_1',
          channelId: 'ch_feishu_new',
          op: 'update',
          providerMessageId: 'om_msg_88',
          contentVersion: 3,
          recipientRef: 'ou_alice',
          status: 'succeeded',
          createdAt: '2026-12-06T03:00:00Z',
        },
      ],
    })
    const updateChanSpy = vi.spyOn(api, 'updateChannel').mockResolvedValue({
      channel: { ...unconfiguredFeishu, version: 2, config: { streamMode: true, appId: 'cli_filled', hasAppSecret: true } },
    })
    const challengeSpy = vi.spyOn(api, 'createIdentityBindingChallenge').mockResolvedValue({
      challenge: {
        id: 'ichal_1',
        code: 'AIB-948271',
        provider: 'feishu',
        appId: 'cli_filled',
        channelId: 'ch_feishu_new',
        expiresAt: '2026-12-06T04:10:00Z',
      },
    })

    const { rerender } = render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'channels', channelId: 'ch_feishu_new' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        tables={[ordersTable]}
      />,
    )

    expect(await screen.findByRole('heading', { level: 1, name: '新建飞书渠道' })).toBeTruthy()
    // Displays read-only capabilities bar & send history from GET /api/v1/channels/{id}/sends
    expect(await screen.findByLabelText('当前生效能力（只读）')).toBeTruthy()
    expect(await screen.findByText('om_msg_88')).toBeTruthy()
    expect(screen.getByText('回写更新')).toBeTruthy()

    // Normal user fills credentials and saves -> payload MUST NOT include `capabilities` or `capabilityPreferences`
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_filled' } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_123' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(updateChanSpy).toHaveBeenCalledTimes(1)
    })
    const savedPayload = updateChanSpy.mock.calls[0][1]
    expect(savedPayload).not.toHaveProperty('capabilities')
    expect(savedPayload).not.toHaveProperty('capabilityPreferences')
    expect(savedPayload.config).toEqual(expect.objectContaining({ appId: 'cli_filled', appSecret: 'sec_123' }))

    // Normal user sees Feishu challenge button, NOT manual binding form
    expect(screen.queryByRole('form', { name: '管理员手工绑定' })).toBeNull()
    expect(screen.queryByLabelText('外部身份 ID')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /获取验证码/ }))
    await waitFor(() => {
      expect(challengeSpy).toHaveBeenCalledWith({ provider: 'feishu', channelId: 'ch_feishu_new' })
    })
    const challengeCodes = await screen.findAllByText('AIB-948271')
    expect(challengeCodes.length).toBeGreaterThanOrEqual(1)

    // Normal user on DingTalk channel does NOT see identity binding section
    rerender(
      <MessagesView
        api={api}
        active
        selection={{ view: 'channels', channelId: 'ch_dingtalk_1' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        tables={[ordersTable]}
      />,
    )
    expect(await screen.findByRole('heading', { level: 1, name: '值班钉钉机器人' })).toBeTruthy()
    expect(screen.queryByLabelText('外部身份绑定管理')).toBeNull()

    // 2. Site admin sees manual binding form and can explicitly toggle capabilityPreferences
    const adminApi = makeApi({ isSiteAdmin: true })
    stubEmptyDefaults(adminApi)
    vi.spyOn(adminApi, 'channels').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { channels: [feishuChannel] } : { channels: [] },
    )
    const adminUpdateSpy = vi.spyOn(adminApi, 'updateChannel').mockResolvedValue({
      channel: { ...feishuChannel, version: 2, capabilityPreferences: { cardCallback: false } },
    })
    const initialBinding: IdentityBinding = {
      id: 'ibind_1',
      provider: 'feishu',
      appId: 'cli_a1b2c3d4',
      externalId: 'ou_existing',
      displayName: '我的主飞书',
      userId: 'user_1',
      verifiedVia: 'manual',
      createdAt: '2026-12-06T00:00:00Z',
    }
    vi.spyOn(adminApi, 'listIdentityBindings').mockResolvedValue({ bindings: [initialBinding] })
    const createBindSpy = vi.spyOn(adminApi, 'createIdentityBinding').mockResolvedValue({
      binding: {
        id: 'ibind_2',
        provider: 'feishu',
        appId: 'cli_a1b2c3d4',
        externalId: 'ou_new_01',
        displayName: '值班手机飞书',
        userId: 'user_1',
        verifiedVia: 'manual',
        createdAt: '2026-12-06T01:00:00Z',
      },
    })
    const deleteBindSpy = vi.spyOn(adminApi, 'deleteIdentityBinding').mockResolvedValue({ ok: true })

    rerender(
      <MessagesView
        api={adminApi}
        active
        selection={{ view: 'channels', channelId: 'ch_feishu_1' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        tables={[ordersTable]}
      />,
    )
    expect(await screen.findByRole('heading', { level: 1, name: '研发群飞书机器人' })).toBeTruthy()
    expect(await screen.findByText('我的主飞书')).toBeTruthy()

    // Explicitly uncheck cardCallback preference -> sends capabilityPreferences (still never sends capabilities)
    fireEvent.click(screen.getByRole('checkbox', { name: /允许卡片交互回调/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(adminUpdateSpy).toHaveBeenCalledWith(
        'ch_feishu_1',
        expect.objectContaining({
          capabilityPreferences: { cardCallback: false },
        }),
      )
    })
    expect(adminUpdateSpy.mock.calls[0][1]).not.toHaveProperty('capabilities')

    // Admin adds & deletes manual binding
    fireEvent.change(screen.getByLabelText('外部身份 ID'), { target: { value: 'ou_new_01' } })
    fireEvent.change(screen.getByLabelText('绑定备注名称'), { target: { value: '值班手机飞书' } })
    fireEvent.click(screen.getByRole('button', { name: /手工绑定/ }))
    await waitFor(() => {
      expect(createBindSpy).toHaveBeenCalledWith({
        provider: 'feishu',
        channelId: 'ch_feishu_1',
        appId: 'cli_a1b2c3d4',
        externalId: 'ou_new_01',
        displayName: '值班手机飞书',
      })
    })
    fireEvent.click(screen.getByRole('button', { name: '解绑 我的主飞书' }))
    await waitFor(() => {
      expect(deleteBindSpy).toHaveBeenCalledWith('ibind_1')
    })
  })

  it('shows the current Case handler and escalation reason only when present', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const question = { ...sampleInteraction, title: '选择交付方式', options: [], details: {}, requestRef: 'agentmsg_1' }
    vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({
      openCount: 4,
      interactions: [
        parseMessageInteraction({ ...question, id: 'intr_owner', caseStage: 'case_owner', canRespond: false }),
        parseMessageInteraction({ ...question, id: 'intr_coordinator', caseStage: 'project_coordinator', escalationReason: '需要项目范围的决策' }),
        parseMessageInteraction({ ...question, id: 'intr_human', caseStage: 'human', escalationReason: '请确认交付时间' }),
        sampleInteraction,
      ],
    })
    render(<MessagesView api={api} active selection={{ view: 'inbox' }} projects={sampleProjects} />)
    expect(await screen.findByText('待 Case 负责人处理')).toBeTruthy()
    expect(screen.getByText('待项目总控处理')).toBeTruthy()
    expect(screen.getByText('待你处理')).toBeTruthy()
    expect(screen.getByText('上报原因 · 需要项目范围的决策')).toBeTruthy()
    expect(screen.getByText('上报原因 · 请确认交付时间')).toBeTruthy()
    expect(screen.getAllByText(/上报原因/)).toHaveLength(2)
    expect(() => parseMessageInteraction({ ...question, caseStage: 'invalid' })).toThrow(/Case 处理阶段/)
  })

  it.each([
    { kind: 'legacy', nativeRequestId: undefined, expected: { answerText: '1. 优先交付？\n[2] 桌面端' } },
    { kind: 'native', nativeRequestId: 'req_1', expected: { questionAnswers: [['桌面端']] } },
  ])('opens the $kind question form in the inbox without displaying internal routing data', async ({ nativeRequestId, expected }) => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const question = parseMessageInteraction({
      ...sampleInteraction, id: 'intr_ask', requestRef: 'ask_123', caseStage: 'parent_session',
      harnessQuestion: true, title: '提问', summary: '交付内容', options: [],
      details: { nativeRequestId, questions: [{ question: '优先交付？', options: ['网页', '桌面端'] }], parentSessionId: 'private-sid' },
    })
    const list = vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({ openCount: 1, interactions: [question] })
    const reply = vi.spyOn(api, 'respondMessageInteraction').mockImplementation(async () => {
      const result = parseMessageInteraction({ ...question, status: 'resolved', canRespond: false,
        resolution: { via: 'case_owner', answerText: '网页', resolvedAt: sampleInteraction.updatedAt } })
      list.mockResolvedValue({ openCount: 0, interactions: [result] })
      return { outcome: 'lost_race', interaction: result }
    })
    render(<MessagesView api={api} active selection={{ view: 'inbox' }} projects={sampleProjects} />)
    fireEvent.click(await screen.findByText('我来回答'))
    expect(screen.queryByText('private-sid')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '桌面端' }))
    fireEvent.click(screen.getByText('提交回答'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_ask', { via: 'web', ...expected, idempotencyKey: expect.any(String) })
    expect(screen.getAllByText(/已由 父会话 回复/).length).toBeGreaterThan(0)
  })

  it('only allows the owner to submit explicit web options for a configuration request in the inbox', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const request = parseMessageInteraction({
      ...sampleInteraction, id: 'intr_cfg', requestRef: 'cfg_1', caseStage: 'human',
      title: '允许配置自动化？', summary: '允许查看和起草当前项目的自动化配置。',
      details: { configurationAction: 'access', reason: '确认项目已有渠道', internal: 'private' },
      options: [{ id: 'allow', name: '允许配置', externalAllowed: false }, { id: 'deny', name: '拒绝', externalAllowed: false }],
    })
    const list = vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({
      openCount: 3, interactions: [request, { ...request, id: 'intr_other', ownerId: 'other', title: '其他人的申请' }, { ...request, id: 'intr_invalid', options: [] }],
    })
    const reply = vi.spyOn(api, 'respondMessageInteraction').mockImplementation(async () => {
      list.mockResolvedValue({ openCount: 0, interactions: [] })
      return { outcome: 'won', interaction: { ...request, status: 'resolved', canRespond: false } }
    })
    render(<MessagesView api={api} active selection={{ view: 'inbox' }} projects={sampleProjects} />)
    const button = await screen.findByRole('button', { name: '允许配置' })
    expect(screen.queryByText('其他人的申请')).toBeNull()
    expect(screen.queryByText('private')).toBeNull()
    expect(screen.queryByText('configurationAction')).toBeNull()
    expect(screen.queryByRole('textbox', { name: '回复 允许配置自动化？' })).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(screen.queryByRole('button', { name: '允许配置' })).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_cfg', expect.objectContaining({ via: 'web', optionId: 'allow' }))
  })

  it('only offers permanent access for a marked platform access request in the inbox', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const request = parseMessageInteraction({
      ...sampleInteraction, id: 'intr_cfg', requestRef: 'cfg_1', caseStage: 'human', configurationRequest: true,
      title: '允许配置自动化？', summary: '允许查看和起草当前项目的自动化配置。',
      details: { configurationAction: 'access' },
      options: [{ id: 'allow', name: '允许 1 小时' }, { id: 'always', name: '永久允许' }, { id: 'deny', name: '拒绝' }]
        .map(option => ({ ...option, externalAllowed: false })),
    })
    vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({ openCount: 3, interactions: [
      request, { ...request, id: 'intr_unmarked', configurationRequest: undefined },
      { ...request, id: 'intr_route', details: { configurationAction: 'route' } },
    ] })
    const reply = vi.spyOn(api, 'respondMessageInteraction').mockResolvedValue({ outcome: 'won', interaction: { ...request, status: 'resolved', canRespond: false } })
    render(<MessagesView api={api} active selection={{ view: 'inbox' }} projects={sampleProjects} />)
    fireEvent.click(await screen.findByRole('button', { name: '永久允许' }))
    await waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith('intr_cfg', expect.objectContaining({ via: 'web', optionId: 'always' })))
  })

  it('handles pending approvals inbox, web-only hints, session jump, and 409 lost_race convergence', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const onOpenSession = vi.fn()
    vi.spyOn(api, 'listMessageInteractions').mockResolvedValue({
      openCount: 1,
      interactions: [sampleInteraction],
    })
    const respondSpy = vi.spyOn(api, 'respondMessageInteraction').mockResolvedValueOnce({
      outcome: 'lost_race',
      detail: 'Already resolved by Alice via feishu',
      interaction: {
        ...sampleInteraction,
        status: 'resolved',
        canRespond: false,
        resolution: {
          optionId: 'allow_once',
          actorUserId: 'user_alice',
          actorName: 'Alice',
          via: 'feishu',
          resolvedAt: '2026-12-06T01:05:00Z',
        },
      },
    })

    render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'inbox' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        onOpenSession={onOpenSession}
      />,
    )

    expect(await screen.findByText('允许执行部署命令吗？')).toBeTruthy()
    expect(screen.getByText(/含高危选项（仅限网页端确认）/)).toBeTruthy()

    // Click session link
    fireEvent.click(screen.getByRole('button', { name: /值班排障助手/ }))
    expect(onOpenSession).toHaveBeenCalledWith('sess_ops_1')

    // Click Approve -> triggers respond with idempotencyKey -> 409 lost_race converges cleanly
    fireEvent.click(screen.getByRole('button', { name: '允许本次' }))
    await waitFor(() => {
      expect(respondSpy).toHaveBeenCalledWith(
        'intr_perm_1',
        expect.objectContaining({
          optionId: 'allow_once',
          via: 'web',
          idempotencyKey: expect.any(String),
        }),
      )
    })
    const raceNotices = await screen.findAllByText(/该请求已由 Alice 通过 飞书 选择「允许本次」/)
    expect(raceNotices.length).toBeGreaterThanOrEqual(1)
  })

  it('renders 3-column flow graph with legacy edges, supports M:N route creation, and opens Event Trace Timeline', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    vi.spyOn(api, 'eventSources').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { sources: [sampleSource] } : { sources: [] },
    )
    vi.spyOn(api, 'channels').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { channels: [feishuChannel] } : { channels: [] },
    )
    vi.spyOn(api, 'getMessageTopology').mockImplementation(async (p) =>
      p?.projectId === 'project_1'
        ? { routes: [sampleRoute], legacyEdges: [sampleLegacyEdge] }
        : { routes: [], legacyEdges: [] },
    )
    const createRouteSpy = vi.spyOn(api, 'createMessageRoute').mockResolvedValue({
      route: { ...sampleRoute, id: 'route_created_1', name: '告警多端分流' },
    })

    const onSelect = vi.fn<(next: MessageSelection) => void>()

    // 1. Overview 3-column flow graph shows both route and legacy edge
    const { rerender } = render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'overview' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        tables={[ordersTable]}
        onSelect={onSelect}
      />,
    )
    const flowRegion = await screen.findByRole('region', { name: '消息流向全景图' })
    expect(within(flowRegion).getByText('核心服务全部会话')).toBeTruthy()
    expect(within(flowRegion).getByText('核心审批多端路由')).toBeTruthy()
    expect(within(flowRegion).getByText('历史直连')).toBeTruthy()

    // Click route node in flow graph navigates to single-route editor
    fireEvent.click(within(flowRegion).getByRole('button', { name: /核心审批多端路由/ }))
    expect(onSelect).toHaveBeenCalledWith({ view: 'routes', routeId: 'route_approval_1' })

    // 2. Routes parent view creates a new M:N route
    rerender(
      <MessagesView
        api={api}
        active
        selection={{ view: 'routes' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        tables={[ordersTable]}
        onSelect={onSelect}
      />,
    )
    fireEvent.change(await screen.findByLabelText(/路由名称/), { target: { value: '告警多端分流' } })
    fireEvent.change(screen.getByLabelText('消息源 1 实例'), { target: { value: 'esrc_ci_1' } })
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))
    await waitFor(() => {
      expect(createRouteSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '告警多端分流',
          deliveryClass: 'notification',
          sources: [expect.objectContaining({ sourceKind: 'event_source', sourceRef: 'esrc_ci_1' })],
        }),
      )
    })

    // 3. Source detail opens Event Trace Timeline Drawer
    const sampleEvent: PlatformEvent = {
      id: 'evt_trace_1',
      sourceId: 'esrc_ci_1',
      summary: '核心服务构建失败',
      sender: 'ci',
      hopCount: 1,
      circuitBroken: false,
      payload: { build: 42 },
      createdAt: '2026-12-06T03:00:00Z',
    }
    const sampleDelivery: EventDelivery = {
      id: 'dlv_1',
      eventId: 'evt_trace_1',
      subscriptionId: 'sub_1',
      routeId: 'route_approval_1',
      targetKind: 'channel',
      targetId: 'ch_feishu_1',
      targetName: '研发群飞书机器人',
      status: 'succeeded',
      lane: 'realtime',
      attempts: 1,
      createdAt: '2026-12-06T03:00:01Z',
    }
    const tracePayload: EventTraceResponse = {
      rootEventId: 'evt_trace_1',
      events: [sampleEvent],
      deliveries: [sampleDelivery],
      interactions: [sampleInteraction],
      sends: [
        {
          id: 'send_1',
          channelId: 'ch_feishu_1',
          channelName: '研发群飞书机器人',
          deliveryId: 'dlv_1',
          interactionId: 'intr_perm_1',
          op: 'update',
          providerMessageId: 'om_card_99',
          contentVersion: 2,
          status: 'succeeded',
          createdAt: '2026-12-06T03:00:05Z',
        },
      ],
    }
    vi.spyOn(api, 'eventSubscriptions').mockResolvedValue({ subscriptions: [] })
    vi.spyOn(api, 'sourceEvents').mockResolvedValue({ events: [sampleEvent] })
    vi.spyOn(api, 'eventDetail').mockResolvedValue({ event: sampleEvent, deliveries: [sampleDelivery] })
    const traceSpy = vi.spyOn(api, 'getMessageEventTrace').mockResolvedValue(tracePayload)

    rerender(
      <MessagesView
        api={api}
        active
        selection={{ view: 'sources', sourceId: 'esrc_ci_1' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        tables={[ordersTable]}
        onSelect={onSelect}
      />,
    )
    fireEvent.click(await screen.findByRole('tab', { name: /事件流与投递记录/ }))
    fireEvent.click(await screen.findByRole('button', { name: /链路追踪/ }))

    await waitFor(() => {
      expect(traceSpy).toHaveBeenCalledWith('evt_trace_1', expect.any(AbortSignal))
    })
    const traceDialog = within(await screen.findByRole('dialog', { name: /事件链路追踪/ }))
    expect(traceDialog.getByText('1. 产生事件（1）')).toBeTruthy()
    expect(traceDialog.getByText('5. 外部消息与卡片回写（1）')).toBeTruthy()
    expect(traceDialog.getByText('回写更新卡片')).toBeTruthy()
    expect(traceDialog.getByText(/om_card_99/)).toBeTruthy()
  })

  it('supports batch run creation (with prefilled table), pause/retry-failed controls, and writeback conflict status', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    vi.spyOn(api, 'scripts').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { scripts: sampleScripts } : { scripts: [] },
    )
    vi.spyOn(api, 'table').mockResolvedValue({
      table: ordersTable,
      permissions: { canWriteRows: true, canManageSchema: true, canShare: true },
    })
    vi.spyOn(api, 'listMessageRuns').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { runs: [sampleRun] } : { runs: [] },
    )
    vi.spyOn(api, 'getMessageRun').mockResolvedValue({ run: sampleRun, items: sampleWorkItems })
    const pauseSpy = vi.spyOn(api, 'pauseMessageRun').mockResolvedValue({
      run: { ...sampleRun, status: 'paused' },
    })
    const retrySpy = vi.spyOn(api, 'retryFailedMessageRun').mockResolvedValue({
      run: { ...sampleRun, status: 'running', failedItems: 0, pendingItems: 4 },
      retried: 1,
    })

    // 1. Run detail view: progress bar, conflict writeback badge, Pause & Retry Failed buttons
    const { rerender } = render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'runs', runId: 'mrun_1' }}
        projects={sampleProjects}
        tables={[ordersTable]}
      />,
    )

    expect(await screen.findByRole('heading', { level: 1, name: '回归用例批量测试' })).toBeTruthy()
    expect(await screen.findByText('TICKET-102')).toBeTruthy()
    expect(screen.getByText('写回冲突')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '暂停' }))
    await waitFor(() => expect(pauseSpy).toHaveBeenCalledWith('mrun_1'))

    fireEvent.click(screen.getByRole('button', { name: /仅重跑失败项/ }))
    await waitFor(() => expect(retrySpy).toHaveBeenCalledWith('mrun_1'))

    // 2. Prefilled table view from DataTable toolbar auto-fills name and table
    rerender(
      <MessagesView
        api={api}
        active
        selection={{ view: 'runs', prefillTableId: 'tbl_orders' }}
        projects={sampleProjects}
        tables={[ordersTable]}
      />,
    )
    const nameInput = (await screen.findByLabelText(/批次名称/)) as HTMLInputElement
    expect(nameInput.value).toBe('客户工单表 · 批量运行')
  })

  it('surfaces explicit error notice with retry instead of silently showing empty state when fetches fail', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const channelsSpy = vi.spyOn(api, 'channels').mockRejectedValue(new Error('503 后端连接中断'))

    render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'channels' }}
        projects={sampleProjects}
      />,
    )

    expect(await screen.findByText(/收发渠道加载失败/)).toBeTruthy()
    expect(screen.getByText(/503 后端连接中断/)).toBeTruthy()
    const beforeCalls = channelsSpy.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(channelsSpy.mock.calls.length).toBeGreaterThan(beforeCalls)
    })
  })

  it('EmailActionConfirmView performs read-only GET preview, supports unauthenticated login roundtrip without losing token, and only POSTs on explicit confirm', async () => {
    const api = makeApi()
    const previewSpy = vi.spyOn(api, 'previewEmailAction').mockResolvedValue({
      interaction: sampleInteraction,
      optionId: 'allow_once',
      optionName: '允许本次',
      expiresAt: '2026-12-06T06:00:00Z',
      canConfirm: true,
    })
    const confirmSpy = vi.spyOn(api, 'confirmEmailAction').mockResolvedValue({
      outcome: 'won',
      interaction: {
        ...sampleInteraction,
        status: 'resolved',
        canRespond: false,
        resolution: {
          optionId: 'allow_once',
          actorUserId: 'user_1',
          actorName: 'Owner',
          via: 'email',
          resolvedAt: '2026-12-06T03:00:00Z',
        },
      },
    })
    const onEnterWorkspace = vi.fn()
    const onRequireLogin = vi.fn()

    // 1. Unauthenticated: previews via GET, shows Login button, never POSTs
    const { rerender } = render(
      <EmailActionConfirmView
        api={api}
        token="tok_email_123"
        currentUser={undefined}
        onRequireLogin={onRequireLogin}
        onEnterWorkspace={onEnterWorkspace}
      />,
    )

    expect(await screen.findByRole('heading', { level: 1, name: '允许执行部署命令吗？' })).toBeTruthy()
    expect(previewSpy).toHaveBeenCalledWith('tok_email_123', expect.any(AbortSignal))
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /确认执行/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /登录并继续确认/ }))
    expect(onRequireLogin).toHaveBeenCalledTimes(1)

    // 2. Returns after login: clears old preview, re-runs read-only GET preview, still does NOT auto-POST until explicit click
    rerender(
      <EmailActionConfirmView
        api={api}
        token="tok_email_123"
        currentUser={{ id: 'user_1', name: 'Owner', email: 'owner@example.test' }}
        onRequireLogin={onRequireLogin}
        onEnterWorkspace={onEnterWorkspace}
      />,
    )
    const confirmBtn = await screen.findByRole('button', { name: /确认执行「允许本次」/ })
    expect(previewSpy).toHaveBeenCalledTimes(2)
    expect(confirmSpy).not.toHaveBeenCalled()

    fireEvent.click(confirmBtn)
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith('tok_email_123')
    })
    expect(await screen.findByText(/确认已提交，操作「允许本次」已生效/)).toBeTruthy()

    // 3. P1-10: Switching account immediately clears prior preview/result and ignores late responses from the old account
    const pendingPreviewResolvers: Array<(v: Awaited<ReturnType<PlatformApi['previewEmailAction']>>) => void> = []
    previewSpy
      .mockImplementationOnce(
        () => new Promise((resolve) => { pendingPreviewResolvers.push(resolve) }),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => { pendingPreviewResolvers.push(resolve) }),
      )

    rerender(
      <EmailActionConfirmView
        api={api}
        token="tok_email_123"
        currentUser={{ id: 'user_2', name: 'Bob', email: 'bob@example.test' }}
        onRequireLogin={onRequireLogin}
        onEnterWorkspace={onEnterWorkspace}
      />,
    )
    // Prior user's confirmation result & preview are cleared immediately
    expect(screen.queryByText(/确认已提交，操作「允许本次」已生效/)).toBeNull()
    expect(screen.queryByRole('heading', { level: 1, name: '允许执行部署命令吗？' })).toBeNull()

    // Switch quickly to user_3 before user_2's preview settles
    rerender(
      <EmailActionConfirmView
        api={api}
        token="tok_email_123"
        currentUser={{ id: 'user_3', name: 'Carol', email: 'carol@example.test' }}
        onRequireLogin={onRequireLogin}
        onEnterWorkspace={onEnterWorkspace}
      />,
    )
    await waitFor(() => expect(pendingPreviewResolvers.length).toBe(2))
    // Late response from user_2 MUST be ignored
    pendingPreviewResolvers[0]({
      interaction: { ...sampleInteraction, title: '旧账号残留预览' },
      optionId: 'allow_once',
      optionName: '允许本次',
      canConfirm: true,
    })
    await Promise.resolve()
    expect(screen.queryByText('旧账号残留预览')).toBeNull()

    // Current user_3 response renders cleanly
    pendingPreviewResolvers[1]({
      interaction: { ...sampleInteraction, title: 'Carol 专属审批预览' },
      optionId: 'allow_once',
      optionName: '允许本次',
      canConfirm: true,
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'Carol 专属审批预览' })).toBeTruthy()
  })

  it('P1-1 & P1-2: isolates global openCount from local filters, refreshes on focus, and submits free-text answer for optionless agent.question', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const optionlessQuestion: MessageInteraction = {
      ...sampleInteraction,
      id: 'intr_q_free',
      title: '请确认发布版本号',
      summary: 'Agent 询问本次发布目标版本号',
      options: [],
    }
    const listSpy = vi.spyOn(api, 'listMessageInteractions').mockImplementation(async (params) => {
      if (params?.projectId === 'project_2') return { openCount: 0, interactions: [] }
      if (params?.status === 'resolved') return { openCount: 0, interactions: [] }
      return { openCount: 5, interactions: [optionlessQuestion] }
    })
    const respondSpy = vi.spyOn(api, 'respondMessageInteraction').mockResolvedValue({
      outcome: 'won',
      interaction: {
        ...optionlessQuestion,
        status: 'resolved',
        canRespond: false,
        resolution: {
          answerText: 'v2.4.0',
          actorUserId: 'user_1',
          actorName: 'Owner',
          via: 'web',
          resolvedAt: '2026-12-06T03:00:00Z',
        },
      },
    })
    const onTreeDataChanged = vi.fn()

    render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'inbox' }}
        projects={sampleProjects}
        onTreeDataChanged={onTreeDataChanged}
      />,
    )

    expect(await screen.findByText('请确认发布版本号')).toBeTruthy()
    expect(screen.getByText('5 项待办')).toBeTruthy()

    // Switch to 已处理 filter -> global badge remains 5 (NOT overwritten by 0!)
    const resolvedTab = screen.getByRole('tab', { name: '已处理' })
    fireEvent.mouseDown(resolvedTab)
    fireEvent.click(resolvedTab)
    await waitFor(() => {
      expect(screen.getByText('5 项待办')).toBeTruthy()
    })
    expect(onTreeDataChanged).not.toHaveBeenCalledWith(expect.objectContaining({ openInteractionCount: 0 }))

    // Switch back to 待处理 and answer optionless agent.question with free text
    const openTab = screen.getByRole('tab', { name: '待处理' })
    fireEvent.mouseDown(openTab)
    fireEvent.click(openTab)
    const replyBox = await screen.findByLabelText('回复 请确认发布版本号')
    fireEvent.change(replyBox, { target: { value: 'v2.4.0' } })
    fireEvent.click(screen.getByRole('button', { name: /提交回复/ }))

    await waitFor(() => {
      expect(respondSpy).toHaveBeenCalledWith(
        'intr_q_free',
        expect.objectContaining({
          answerText: 'v2.4.0',
          via: 'web',
          idempotencyKey: expect.any(String),
        }),
      )
    })

    // Window focus triggers lightweight auto-refresh
    const callsBeforeFocus = listSpy.mock.calls.length
    fireEvent(window, new Event('focus'))
    await waitFor(() => {
      expect(listSpy.mock.calls.length).toBeGreaterThan(callsBeforeFocus)
    })
  })

  it('P1-5: preserves expectedVersion, target id & targetConfig.rawPayloadColId when target unchanged, clears old id on target change, and removes route maxConcurrency', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    const secondTable: TableSummary = {
      ...ordersTable,
      id: 'tbl_orders_v2',
      name: '备选工单表',
    }
    const richRoute: MessageRoute = {
      ...sampleRoute,
      id: 'route_rich_1',
      name: '高级工单入库路由',
      version: 7,
      sources: [
        {
          id: 'rsrc_rich_1',
          routeId: 'route_rich_1',
          sourceKind: 'event_source',
          sourceRef: 'esrc_ci_1',
          sourceName: '生产构建事件流',
          emitterMode: 'stream',
          eventTypes: ['ci.failed'],
          filter: { keyword: 'prod', fieldPath: '$.severity', equalsValue: 'critical', equals: 1 },
          createdAt: '2026-12-06T00:00:00Z',
        },
      ],
      targets: [
        {
          id: 'rtgt_table_keep',
          routeId: 'route_rich_1',
          targetKind: 'table',
          targetId: 'tbl_orders',
          targetName: '客户工单表',
          enabled: true,
          status: 'active',
          tableMode: 'upsert',
          upsertKeyColumn: 'col_ticket_no',
          columnMappings: [{ columnId: 'col_title', jsonPath: '$.summary' }],
          targetConfig: { rawPayloadColId: 'col_output', preserveExtra: true },
          rawPayloadColId: 'col_output',
          createdAt: '2026-12-06T00:00:00Z',
          updatedAt: '2026-12-06T00:00:00Z',
        },
      ],
    }
    let currentRoute: MessageRoute = richRoute
    vi.spyOn(api, 'eventSources').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { sources: [sampleSource] } : { sources: [] },
    )
    vi.spyOn(api, 'getMessageTopology').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { routes: [currentRoute], legacyEdges: [] } : { routes: [], legacyEdges: [] },
    )
    const updateRouteSpy = vi.spyOn(api, 'updateMessageRoute').mockImplementation(async (_id, input) => {
      currentRoute = {
        ...currentRoute,
        name: input.name,
        version: currentRoute.version + 1,
      }
      return { route: currentRoute }
    })

    render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'routes', routeId: 'route_rich_1' }}
        projects={sampleProjects}
        tables={[ordersTable, secondTable]}
      />,
    )

    expect(await screen.findByRole('heading', { level: 1, name: '高级工单入库路由' })).toBeTruthy()
    const nameInput = screen.getByLabelText(/路由名称/) as HTMLInputElement
    await waitFor(() => expect(nameInput.value).toBe('高级工单入库路由'))
    // Policy shows only server-supported fixed modes and NO maxConcurrency input
    expect(screen.getByText('任一端处理即完成')).toBeTruthy()
    expect(screen.getByText('继续等待')).toBeTruthy()
    expect(screen.queryByText(/超时升级/)).toBeNull()
    expect(screen.queryByText(/广播到所有目标/)).toBeNull()
    expect(screen.queryByLabelText(/批量并发上限/)).toBeNull()

    fireEvent.change(nameInput, { target: { value: '高级工单入库路由-改名' } })
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))

    await waitFor(() => {
      expect(updateRouteSpy).toHaveBeenCalledTimes(1)
    })
    const firstPayload = updateRouteSpy.mock.calls[0][1]
    expect(firstPayload).toMatchObject({
      name: '高级工单入库路由-改名',
      expectedVersion: 7,
      policy: { consumeMode: 'any', onTimeout: 'keep_waiting' },
      sources: [
        expect.objectContaining({
          filter: { keyword: 'prod', fieldPath: '$.severity', equalsValue: 'critical', equals: 1 },
        }),
      ],
      targets: [
        expect.objectContaining({
          id: 'rtgt_table_keep',
          tableMode: 'upsert',
          upsertKeyColumn: 'col_ticket_no',
          columnMappings: [{ columnId: 'col_title', jsonPath: '$.summary' }],
          targetConfig: { rawPayloadColId: 'col_output', preserveExtra: true },
        }),
      ],
    })
    expect(firstPayload.policy).not.toHaveProperty('maxConcurrency')
    expect(firstPayload.targets[0]).not.toHaveProperty('rawPayloadColId')

    // Wait for first save to settle (version 7 -> 8) before changing targetId
    expect(await screen.findByRole('heading', { level: 1, name: '高级工单入库路由-改名' })).toBeTruthy()

    // Now change targetId to a different table -> old target id & old table targetConfig MUST be cleared
    fireEvent.change(screen.getByLabelText('目标 1 实例'), { target: { value: 'tbl_orders_v2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))
    await waitFor(() => {
      expect(updateRouteSpy).toHaveBeenCalledTimes(2)
    })
    const secondPayload = updateRouteSpy.mock.calls[1][1]
    expect(secondPayload.targets[0].targetId).toBe('tbl_orders_v2')
    expect(secondPayload.targets[0]).not.toHaveProperty('id')
    expect(secondPayload.targets[0]).not.toHaveProperty('targetConfig')
  })

  it('P1-7 & P1-8: filters batch run resources by scope/column types, separates conflictItems, and avoids showing Not Found on channel deep-link load error', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)

    const personalScript: ScriptSummary = {
      ...sampleScripts[0],
      id: 'scr_personal_1',
      scope: 'personal',
      projectId: undefined,
      name: '个人脚本',
    }
    const tableWithIncompatibleCols: TableSummary = {
      ...ordersTable,
      columns: [
        ...ordersTable.columns,
        { id: 'col_num', name: '数值列', type: 'number', ord: 6, unique: false, config: {} },
        { id: 'col_lookup', name: '查找列', type: 'lookup', ord: 7, unique: false, config: {} },
      ],
    }
    vi.spyOn(api, 'scripts').mockImplementation(async (p) =>
      p?.scope === 'personal' ? { scripts: [personalScript] } : p?.projectId === 'project_1' ? { scripts: sampleScripts } : { scripts: [] },
    )
    vi.spyOn(api, 'table').mockResolvedValue({
      table: tableWithIncompatibleCols,
      permissions: { canWriteRows: true, canManageSchema: true, canShare: true },
    })
    const conflictOnlyRun: MessageBatchRun = {
      ...sampleRun,
      id: 'mrun_conflict',
      status: 'completed_with_errors',
      failedItems: 0,
      conflictItems: 3,
    }
    vi.spyOn(api, 'listMessageRuns').mockResolvedValue({ runs: [conflictOnlyRun] })
    vi.spyOn(api, 'getMessageRun').mockResolvedValue({ run: conflictOnlyRun, items: [] })

    // 1. Run detail with conflictItems=3 and failedItems=0 shows conflict banner and hides 仅重跑失败项
    const { rerender } = render(
      <MessagesView
        api={api}
        active
        selection={{ view: 'runs', runId: 'mrun_conflict' }}
        projects={sampleProjects}
        tables={[tableWithIncompatibleCols]}
      />,
    )
    expect(await screen.findByText(/版本冲突 3 条，需重新快照/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /仅重跑失败项/ })).toBeNull()

    // 2. Prefilled table has writeback OFF by default, filters incompatible column types, and blocks empty writeback submit
    rerender(
      <MessagesView
        api={api}
        active
        selection={{ view: 'runs', prefillTableId: 'tbl_orders' }}
        projects={sampleProjects}
        tables={[tableWithIncompatibleCols]}
      />,
    )
    const wbSwitch = (await screen.findByRole('switch', { name: /把执行结果写回原数据表格/ })) as HTMLInputElement
    expect(wbSwitch.checked).toBe(false)

    // Scope is project_1 -> script picker contains 告警归因脚本 and NOT 个人脚本
    fireEvent.click(screen.getByRole('button', { name: /执行脚本/ }))
    expect(screen.getByRole('option', { name: /告警归因脚本/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /个人脚本/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /告警归因脚本/ }))

    // Enable writeback -> submit disabled until a valid column is chosen; incompatible columns excluded
    fireEvent.click(wbSwitch)
    expect((screen.getByRole('button', { name: /启动批量运行/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /状态回写列/ }))
    expect(screen.getByRole('option', { name: '执行状态' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: '数值列' })).toBeNull()
    expect(screen.queryByRole('option', { name: '查找列' })).toBeNull()
    expect(screen.queryByRole('option', { name: '关联客户' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: '执行状态' }))
    expect((screen.getByRole('button', { name: /启动批量运行/ }) as HTMLButtonElement).disabled).toBe(false)

    // P1-7 polish: parent re-render with a fresh tables array reference MUST NOT reset writeback state for the same prefillTableId
    rerender(
      <MessagesView
        api={api}
        active
        selection={{ view: 'runs', prefillTableId: 'tbl_orders' }}
        projects={sampleProjects}
        tables={[{ ...tableWithIncompatibleCols }]}
      />,
    )
    expect((screen.getByRole('switch', { name: /把执行结果写回原数据表格/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('button', { name: /启动批量运行/ }) as HTMLButtonElement).disabled).toBe(false)

    // 3. P1-8: Deep-linked channel load error renders ONLY error notice, NOT "未找到"
    const failingApi = makeApi()
    stubEmptyDefaults(failingApi)
    vi.spyOn(failingApi, 'channels').mockRejectedValue(new Error('502 网关异常'))
    rerender(
      <MessagesView
        api={failingApi}
        active
        selection={{ view: 'channels', channelId: 'ch_feishu_1' }}
        projects={sampleProjects}
      />,
    )
    expect(await screen.findByText(/渠道加载失败/)).toBeTruthy()
    expect(screen.queryByText(/未找到指定的渠道实例/)).toBeNull()
  })

  it('P2-1: strictly separates generic 409/403 errors from business outcomes and rejects unknown outcome values', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            outcome: 'lost_race',
            detail: 'Already answered',
            interaction: {
              ...sampleInteraction,
              status: 'resolved',
              canRespond: false,
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'WEB_CONFIRMATION_REQUIRED',
            message: '高危权限仅限网页确认',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'CONCURRENT_MODIFICATION',
            message: '通用 409 冲突错误',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            outcome: 'mystery_status',
            interaction: sampleInteraction,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    vi.stubGlobal('fetch', fetcher)

    const api = new PlatformApi('https://controller.example', 'token-test')
    const raceRes = await api.respondMessageInteraction('intr_perm_1', {
      optionId: 'allow_once',
      idempotencyKey: 'idem-1',
    })
    expect(raceRes.outcome).toBe('lost_race')
    expect(raceRes.interaction.status).toBe('resolved')

    await expect(
      api.respondMessageInteraction('intr_perm_1', { optionId: 'allow_always', idempotencyKey: 'idem-2' }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'WEB_CONFIRMATION_REQUIRED',
      message: '高危权限仅限网页确认',
    })

    // Generic 409 with top-level code (not business outcome) MUST throw ApiError
    await expect(
      api.respondMessageInteraction('intr_perm_1', { optionId: 'allow_once', idempotencyKey: 'idem-3' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONCURRENT_MODIFICATION',
      message: '通用 409 冲突错误',
    })

    // Unknown outcome value MUST throw INVALID_RESPONSE instead of defaulting to 'won'
    await expect(
      api.respondMessageInteraction('intr_perm_1', { optionId: 'allow_once', idempotencyKey: 'idem-4' }),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
  })

  it('P1-1: shares a single global openCount source of truth between left tree and MessagesOverviewView on focus refresh', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({
      scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 }],
      limits: { maxContentBytes: 65536, maxItemsPerScope: 100, maxTotalItems: 1000, maxHistoryPerItem: 10, maxTokensPerUser: 10 },
    })
    vi.spyOn(api, 'memoryItems').mockResolvedValue({ items: [], total: 0, hasMore: false })
    vi.spyOn(api, 'tables').mockResolvedValue({ tables: [] })
    let serverOpenCount = 2
    vi.spyOn(api, 'listMessageInteractions').mockImplementation(async () => ({
      openCount: serverOpenCount,
      interactions: [],
    }))

    window.history.replaceState(null, '', '/?msgView=overview')
    render(
      <InformationWorkspace
        api={api}
        active
        projects={sampleProjects}
        sessions={sampleSessions}
      />,
    )

    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    expect(await rail.findByLabelText('2 项待处理')).toBeTruthy()
    const pendingBanner = await screen.findByRole('region', { name: '待处理提醒' })
    expect(pendingBanner.textContent).toContain('2')

    // Simulate background answer on another device -> window focus refreshes shared msgOpenCount in InformationWorkspace
    serverOpenCount = 7
    fireEvent(window, new Event('focus'))
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '待处理提醒' }).textContent).toContain('7')
    })
    expect(rail.getByLabelText('7 项待处理')).toBeTruthy()
  })

  it('P1-1 race guard: controlled MessagesView delegates openCount to outer single sequenced loader and ignores stale slow responses', async () => {
    const api = makeApi()
    stubEmptyDefaults(api)
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({
      scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 }],
      limits: { maxContentBytes: 65536, maxItemsPerScope: 100, maxTotalItems: 1000, maxHistoryPerItem: 10, maxTokensPerUser: 10 },
    })
    vi.spyOn(api, 'memoryItems').mockResolvedValue({ items: [], total: 0, hasMore: false })
    vi.spyOn(api, 'tables').mockResolvedValue({ tables: [] })

    const openResolvers: Array<(v: { openCount: number; interactions: MessageInteraction[] }) => void> = []
    const listInteractionsSpy = vi.spyOn(api, 'listMessageInteractions').mockImplementation(
      () => new Promise((resolve) => { openResolvers.push(resolve) }),
    )
    const topoResolvers: Array<(v: { routes: MessageRoute[]; legacyEdges: LegacyTopologyEdge[] }) => void> = []
    vi.spyOn(api, 'getMessageTopology').mockImplementation(
      () => new Promise((resolve) => { topoResolvers.push(resolve) }),
    )

    window.history.replaceState(null, '', '/?msgView=overview')
    render(
      <InformationWorkspace
        api={api}
        active
        projects={sampleProjects}
        sessions={sampleSessions}
      />,
    )

    // Controlled MessagesView MUST NOT issue a duplicate listMessageInteractions call on mount
    await waitFor(() => expect(openResolvers.length).toBe(1))
    expect(listInteractionsSpy).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(topoResolvers.length).toBeGreaterThanOrEqual(1))

    // Newer focus poll starts while initial openCount request and slow overview topology request are still pending
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect(openResolvers.length).toBe(2))

    // Newer poll resolves first with openCount = 7
    openResolvers[1]({ openCount: 7, interactions: [] })
    const rail = within(screen.getByRole('complementary', { name: '信息导航' }))
    expect(await rail.findByLabelText('7 项待处理')).toBeTruthy()
    expect((await screen.findByRole('region', { name: '待处理提醒' })).textContent).toContain('7')

    // Stale initial openCount request resolves late with 1, and slow MessagesView Promise.all finishes late -> MUST NOT overwrite 7!
    openResolvers[0]({ openCount: 1, interactions: [] })
    for (const resolveTopo of topoResolvers) {
      resolveTopo({ routes: [sampleRoute], legacyEdges: [] })
    }
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '消息流向全景图' }).textContent).toContain('核心审批多端路由')
    })
    expect(rail.getByLabelText('7 项待处理')).toBeTruthy()
    expect(screen.getByRole('region', { name: '待处理提醒' }).textContent).toContain('7')

    // Explicit refresh in Overview delegates to the outer single sequenced loader
    fireEvent.click(screen.getByRole('button', { name: '刷新消息全景' }))
    await waitFor(() => expect(openResolvers.length).toBe(3))
    openResolvers[2]({ openCount: 4, interactions: [] })
    expect(await rail.findByLabelText('4 项待处理')).toBeTruthy()
    expect(screen.getByRole('region', { name: '待处理提醒' }).textContent).toContain('4')
  })

  it('enforces site-admin system scope isolation and saves routes with severities, routeKey, cooldownSeconds, and resident_agent targets', async () => {
    const sampleMachines: Machine[] = [
      {
        id: 'machine_prod_1',
        ownerId: 'user_1',
        name: '生产节点 A',
        os: 'linux',
        arch: 'amd64',
        version: '1.0',
        instanceId: 'inst_1',
        capacity: 4,
        roots: ['/srv'],
        harnesses: [],
        lastSeen: '2026-12-07T00:00:00Z',
        online: true,
        revoked: false,
      },
    ]
    const sampleResidentAgents: ResidentAgent[] = [
      {
        id: 'agt_sys_healer',
        scope: 'system',
        ownerId: 'admin_1',
        name: '系统集群守护',
        roleKind: 'healer',
        enabled: true,
        sortOrder: 0,
        epoch: 1,
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'agt_proj_router',
        scope: 'project',
        projectId: 'project_1',
        ownerId: 'user_1',
        name: '项目总 Router',
        roleKind: 'router',
        enabled: true,
        sortOrder: 0,
        epoch: 1,
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'agt_proj_healer',
        scope: 'project',
        projectId: 'project_1',
        ownerId: 'user_1',
        parentAgentId: 'agt_proj_router',
        name: '排障自愈专家',
        roleKind: 'healer',
        enabled: true,
        sortOrder: 10,
        epoch: 1,
        createdAt: '2026-12-07T00:01:00Z',
        updatedAt: '2026-12-07T00:01:00Z',
      },
    ]

    // 1. Ordinary non-admin user: MUST NOT request scope='system' and MUST NOT see 系统全局 option
    const nonAdminApi = makeApi({ isSiteAdmin: false })
    stubEmptyDefaults(nonAdminApi)
    const nonAdminTopoSpy = vi.spyOn(nonAdminApi, 'getMessageTopology').mockResolvedValue({ routes: [], legacyEdges: [] })
    const view = render(
      <MessagesView
        api={nonAdminApi}
        active
        selection={{ view: 'routes' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        machines={sampleMachines}
        residentAgents={sampleResidentAgents}
      />,
    )
    await waitFor(() => expect(nonAdminTopoSpy).toHaveBeenCalled())
    expect(nonAdminTopoSpy.mock.calls.some((call) => call[0]?.scope === 'system')).toBe(false)

    // Open 归属空间 picker and ensure 系统全局 is absent
    fireEvent.click(screen.getByRole('button', { name: /归属空间/ }))
    expect(screen.queryByRole('option', { name: '系统全局' })).toBeNull()
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })

    // Non-admin project route with resident_agent source + routeKey + severities + cooldownSeconds -> resident_agent target
    const nonAdminCreateSpy = vi.spyOn(nonAdminApi, 'createMessageRoute').mockImplementation(async (input) => ({
      route: {
        id: 'rt_proj_relay',
        scope: input.scope ?? 'project',
        projectId: input.projectId,
        ownerId: 'user_1',
        name: input.name,
        description: input.description ?? '',
        deliveryClass: input.deliveryClass,
        enabled: input.enabled ?? true,
        policy: input.policy ?? {},
        version: 1,
        sources: input.sources.map((s, i) => ({
          id: `rsrc_${i}`,
          routeId: 'rt_proj_relay',
          sourceKind: s.sourceKind,
          sourceRef: s.sourceRef,
          emitterMode: s.emitterMode ?? 'stream',
          eventTypes: s.eventTypes ?? [],
          severities: s.severities,
          filter: s.filter,
          createdAt: '2026-12-07T00:00:00Z',
        })),
        targets: input.targets.map((t, i) => ({
          id: `rtgt_${i}`,
          routeId: 'rt_proj_relay',
          targetKind: t.targetKind,
          targetId: t.targetId,
          enabled: t.enabled ?? true,
          status: 'active',
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        })),
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
    }))

    fireEvent.click(screen.getByRole('button', { name: /归属空间/ }))
    fireEvent.click(screen.getByRole('option', { name: /项目 · 核心服务/ }))
    fireEvent.change(screen.getByLabelText(/路由名称/), { target: { value: 'Router 接力至排障自愈' } })
    fireEvent.click(screen.getByRole('button', { name: '5 分钟' }))
    fireEvent.change(screen.getByLabelText('消息源 1 类型'), { target: { value: 'resident_agent' } })
    fireEvent.change(screen.getByLabelText('消息源 1 实例'), { target: { value: 'agt_proj_router' } })
    fireEvent.change(screen.getByLabelText('消息源 1 路由分发标签'), { target: { value: 'ops' } })
    const sevGroup = screen.getByRole('group', { name: '消息源 1 严重度分级' })
    fireEvent.click(within(sevGroup).getByRole('button', { name: '故障' }))
    fireEvent.click(within(sevGroup).getByRole('button', { name: '严重' }))
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'resident_agent' } })
    fireEvent.change(screen.getByLabelText('目标 1 实例'), { target: { value: 'agt_proj_healer' } })
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))

    await waitFor(() => expect(nonAdminCreateSpy).toHaveBeenCalledTimes(1))
    expect(nonAdminCreateSpy.mock.calls[0][0]).toMatchObject({
      scope: 'project',
      projectId: 'project_1',
      name: 'Router 接力至排障自愈',
      policy: expect.objectContaining({ cooldownSeconds: 300 }),
      sources: [
        expect.objectContaining({
          sourceKind: 'resident_agent',
          sourceRef: 'agt_proj_router',
          severities: ['error', 'critical'],
          filter: { fieldPath: 'routeKey', equalsValue: 'ops' },
        }),
      ],
      targets: [
        expect.objectContaining({
          targetKind: 'resident_agent',
          targetId: 'agt_proj_healer',
        }),
      ],
    })

    // 2. Site admin user: sees 系统全局, queries scope='system', and can route system_health -> editable project resident_agent
    view.unmount()
    const adminApi = makeApi({ isSiteAdmin: true })
    stubEmptyDefaults(adminApi)
    const adminTopoSpy = vi.spyOn(adminApi, 'getMessageTopology').mockResolvedValue({ routes: [], legacyEdges: [] })
    const adminCreateSpy = vi.spyOn(adminApi, 'createMessageRoute').mockImplementation(async (input) => ({
      route: {
        id: 'rt_sys_heal',
        scope: input.scope ?? 'system',
        ownerId: 'user_1',
        name: input.name,
        description: '',
        deliveryClass: input.deliveryClass,
        enabled: true,
        policy: input.policy ?? {},
        version: 1,
        sources: [],
        targets: [],
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
    }))

    render(
      <MessagesView
        api={adminApi}
        active
        selection={{ view: 'routes' }}
        projects={sampleProjects}
        sessions={sampleSessions}
        machines={sampleMachines}
        residentAgents={sampleResidentAgents}
      />,
    )
    await waitFor(() => expect(adminTopoSpy.mock.calls.some((call) => call[0]?.scope === 'system')).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: /归属空间/ }))
    fireEvent.click(screen.getByRole('option', { name: '系统全局' }))
    fireEvent.change(screen.getByLabelText(/路由名称/), { target: { value: '系统健康自举自愈' } })
    fireEvent.change(screen.getByLabelText('消息源 1 类型'), { target: { value: 'system_health' } })
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'resident_agent' } })
    // Cross-scope target: site admin can route system_health to editable project's healer!
    fireEvent.change(screen.getByLabelText('目标 1 实例'), { target: { value: 'agt_proj_healer' } })
    fireEvent.click(screen.getByRole('button', { name: '创建路由' }))

    await waitFor(() => expect(adminCreateSpy).toHaveBeenCalledTimes(1))
    expect(adminCreateSpy.mock.calls[0][0]).toMatchObject({
      scope: 'system',
      sources: [expect.objectContaining({ sourceKind: 'system_health', sourceRef: 'platform' })],
      targets: [expect.objectContaining({ targetKind: 'resident_agent', targetId: 'agt_proj_healer' })],
    })
  })

  it('supports site-admin system scope filtering & badge in MessagesInboxView and preserves filter.equals when editing routeKey', async () => {
    // 1. Site admin inbox shows 系统全局 filter, queries scope='system', and displays 系统全局 badge on system interactions
    const adminApi = makeApi({ isSiteAdmin: true })
    stubEmptyDefaults(adminApi)
    const systemInteraction: MessageInteraction = {
      id: 'intr_sys_1',
      scope: 'system',
      ownerId: 'user_1',
      subjectKind: 'session',
      subjectId: 'sess_sys_1',
      subjectName: '系统守护会话',
      title: '批准 K8s 集群扩容',
      summary: '系统健康自愈请求批准扩容共享集群',
      details: {},
      options: [{ id: 'approve', name: '批准执行', externalAllowed: false }],
      status: 'open',
      version: 1,
      canRespond: true,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const inboxSpy = vi.spyOn(adminApi, 'listMessageInteractions').mockResolvedValue({
      openCount: 1,
      interactions: [systemInteraction],
    })

    const inboxView = render(
      <MessagesView
        api={adminApi}
        active
        selection={{ view: 'inbox' }}
        projects={sampleProjects}
      />,
    )

    expect(await screen.findByText('批准 K8s 集群扩容')).toBeTruthy()
    expect(screen.getByText('系统全局')).toBeTruthy()

    expect(screen.queryByRole('tab', { name: '事项与委派' })).toBeNull()
    expect(screen.getByRole('tablist', { name: '待处理状态筛选' })).toBeTruthy()

    const adminScopeCombo = screen.getByRole('combobox', { name: /按空间筛选/ })
    fireEvent.keyDown(adminScopeCombo, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: '系统全局' }))
    await waitFor(() => {
      expect(inboxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'open', scope: 'system' }),
        expect.anything(),
      )
    })

    inboxView.unmount()

    // Non-admin inbox MUST NOT expose 系统全局 option
    const userApi = makeApi({ isSiteAdmin: false })
    stubEmptyDefaults(userApi)
    render(
      <MessagesView
        api={userApi}
        active
        selection={{ view: 'inbox' }}
        projects={sampleProjects}
      />,
    )
    const userScopeCombo = screen.getByRole('combobox', { name: /按空间筛选/ })
    fireEvent.keyDown(userScopeCombo, { key: 'ArrowDown' })
    expect(screen.queryByRole('option', { name: '系统全局' })).toBeNull()
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })

    // 2. Editing routeKey on a resident_agent route source preserves existing filter.equals and keyword
    const existingRouteWithEquals: MessageRoute = {
      id: 'rt_preserve_eq',
      scope: 'project',
      projectId: 'project_1',
      ownerId: 'user_1',
      name: '保留高级过滤路由',
      description: '',
      deliveryClass: 'notification',
      enabled: true,
      policy: { consumeMode: 'any', delayExternalSeconds: 0, cooldownSeconds: 60, onTimeout: 'keep_waiting' },
      version: 2,
      sources: [
        {
          id: 'rsrc_eq_1',
          routeId: 'rt_preserve_eq',
          sourceKind: 'resident_agent',
          sourceRef: 'agt_proj_router',
          emitterMode: 'stream',
          eventTypes: ['agent.route'],
          filter: { keyword: 'timeout', fieldPath: 'routeKey', equalsValue: 'ops', equals: { env: 'prod' } },
          createdAt: '2026-12-07T00:00:00Z',
        },
      ],
      targets: [
        {
          id: 'rtgt_eq_1',
          routeId: 'rt_preserve_eq',
          targetKind: 'resident_agent',
          targetId: 'agt_proj_healer',
          enabled: true,
          status: 'active',
          createdAt: '2026-12-07T00:00:00Z',
          updatedAt: '2026-12-07T00:00:00Z',
        },
      ],
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const routeApi = makeApi({ isSiteAdmin: false })
    stubEmptyDefaults(routeApi)
    vi.spyOn(routeApi, 'getMessageTopology').mockImplementation(async (p) =>
      p?.projectId === 'project_1' ? { routes: [existingRouteWithEquals], legacyEdges: [] } : { routes: [], legacyEdges: [] },
    )
    const updateSpy = vi.spyOn(routeApi, 'updateMessageRoute').mockResolvedValue({ route: existingRouteWithEquals })

    render(
      <MessagesView
        api={routeApi}
        active
        selection={{ view: 'routes', routeId: 'rt_preserve_eq' }}
        projects={sampleProjects}
        residentAgents={[
          {
            id: 'agt_proj_router',
            scope: 'project',
            projectId: 'project_1',
            ownerId: 'user_1',
            name: '项目总 Router',
            roleKind: 'router',
            enabled: true,
            sortOrder: 0,
            epoch: 1,
            createdAt: '2026-12-07T00:00:00Z',
            updatedAt: '2026-12-07T00:00:00Z',
          },
          {
            id: 'agt_proj_healer',
            scope: 'project',
            projectId: 'project_1',
            ownerId: 'user_1',
            name: '排障自愈专家',
            roleKind: 'healer',
            enabled: true,
            sortOrder: 10,
            epoch: 1,
            createdAt: '2026-12-07T00:00:00Z',
            updatedAt: '2026-12-07T00:00:00Z',
          },
        ]}
      />,
    )

    const routeKeyInput = await screen.findByLabelText('消息源 1 路由分发标签')
    expect((routeKeyInput as HTMLInputElement).value).toBe('ops')
    fireEvent.change(routeKeyInput, { target: { value: 'frontend' } })
    fireEvent.click(screen.getByRole('button', { name: '保存路由' }))

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1))
    expect(updateSpy.mock.calls[0][1].sources[0].filter).toEqual({
      keyword: 'timeout',
      fieldPath: 'routeKey',
      equalsValue: 'frontend',
      equals: { env: 'prod' },
    })
  })

  it('loads system-scoped scripts and tables for site admins in system routes and batch runs while isolating non-admins', async () => {
    const systemScript: ScriptSummary = {
      id: 'scr_sys_diag',
      scope: 'system',
      ownerId: 'admin_1',
      name: '集群健康诊断脚本',
      description: '系统级排障',
      runtime: 'python',
      executionMode: 'inline',
      concurrencyPolicy: 'queue',
      timeoutSeconds: 180,
      cronEnabled: false,
      version: 1,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const systemTable: TableSummary = {
      id: 'tbl_sys_alerts',
      scope: 'system',
      ownerId: 'admin_1',
      name: '平台故障台账',
      description: '系统全局告警记录',
      primaryColId: 'col_title',
      schemaVersion: 1,
      revision: 1,
      rowEstimate: 0,
      columns: [{ id: 'col_title', name: '标题', type: 'primary_text', ord: 0, unique: false, config: {} }],
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }

    const adminApi = makeApi({ isSiteAdmin: true })
    stubEmptyDefaults(adminApi)
    const scriptsSpy = vi.spyOn(adminApi, 'scripts').mockImplementation(async (params) =>
      params?.scope === 'system' ? { scripts: [systemScript] } : { scripts: [sampleScripts[0]] },
    )
    const tablesSpy = vi.spyOn(adminApi, 'tables').mockImplementation(async (params) =>
      params?.scope === 'system' ? { tables: [systemTable] } : { tables: [] },
    )

    const view = render(
      <MessagesView
        api={adminApi}
        active
        selection={{ view: 'routes' }}
        projects={sampleProjects}
        tables={[ordersTable]}
      />,
    )

    await waitFor(() => {
      expect(scriptsSpy.mock.calls.some((call) => call[0]?.scope === 'system')).toBe(true)
      expect(tablesSpy.mock.calls.some((call) => call[0]?.scope === 'system')).toBe(true)
    })

    // Switch route scope to 系统全局 and verify system table & script targets are selectable
    fireEvent.click(screen.getByRole('button', { name: /归属空间/ }))
    fireEvent.click(screen.getByRole('option', { name: '系统全局' }))
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'table' } })
    expect(await screen.findByRole('option', { name: '[系统] 平台故障台账' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('目标 1 类型'), { target: { value: 'script' } })
    expect(await screen.findByRole('option', { name: '[系统] 集群健康诊断脚本' })).toBeTruthy()

    // Switch to 批量运行 view -> site admin sees 系统全局批量运行 and system table/script options
    view.rerender(
      <MessagesView
        api={adminApi}
        active
        selection={{ view: 'runs' }}
        projects={sampleProjects}
        tables={[ordersTable]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /归属空间/ }))
    fireEvent.click(screen.getByRole('option', { name: '系统全局批量运行' }))
    fireEvent.click(screen.getByRole('button', { name: /来源数据表格/ }))
    expect(await screen.findByRole('option', { name: /\[系统\] 平台故障台账/ })).toBeTruthy()
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: /执行脚本/ }))
    expect(await screen.findByRole('option', { name: /\[系统\] 集群健康诊断脚本/ })).toBeTruthy()

    view.unmount()

    // Non-admin user MUST NOT query scope='system' scripts/tables or see 系统全局批量运行
    const nonAdminApi = makeApi({ isSiteAdmin: false })
    stubEmptyDefaults(nonAdminApi)
    const userScriptsSpy = vi.spyOn(nonAdminApi, 'scripts').mockResolvedValue({ scripts: [] })
    const userTablesSpy = vi.spyOn(nonAdminApi, 'tables').mockResolvedValue({ tables: [] })
    render(
      <MessagesView
        api={nonAdminApi}
        active
        selection={{ view: 'runs' }}
        projects={sampleProjects}
        tables={[ordersTable]}
      />,
    )
    await waitFor(() => expect(userScriptsSpy).toHaveBeenCalled())
    expect(userScriptsSpy.mock.calls.some((call) => call[0]?.scope === 'system')).toBe(false)
    expect(userTablesSpy.mock.calls.some((call) => call[0]?.scope === 'system')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /归属空间/ }))
    expect(screen.queryByRole('option', { name: '系统全局批量运行' })).toBeNull()
  })
})
