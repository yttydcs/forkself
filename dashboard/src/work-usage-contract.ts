import { taskStates } from './case-board-contract'
import { createContractValidators, isValidRfc3339Timestamp } from './shared/contract-validators'

export type UsageView = 'days' | 'cases' | 'residents' | 'sessions' | 'models' | 'tasks'
export type UsageQuery = {
  projectId: string
  view: UsageView
  since: string
  until: string
  caseId?: string
  sort?: 'tokens' | 'duration'
  limit: number
  offset: number
}

export class UsageContractError extends Error {}
const { asObject: object, asArray: array, asString: text, asIdentifier: id, asOptionalString: optional,
  asSafeInteger: integer, asNonNegativeInt: count, asOneOf: oneOf } = createContractValidators(message => new UsageContractError(message))

function timestamp(value: unknown, label: string) {
  const stamp = id(value, label)
  if (!isValidRfc3339Timestamp(stamp)) throw new UsageContractError(label + '无效。')
  return stamp
}

function metrics(value: unknown) {
  const data = object(value, '运行指标')
  const sessionCount = count(data.sessionCount, '会话数')
  return {
    sessionCount, measuredSessions: integer(data.measuredSessions, '有用量记录的会话数', 0, sessionCount),
    inputTokens: count(data.inputTokens, '输入 Token'), cachedTokens: count(data.cachedTokens, '缓存读取 Token'),
    cacheWriteTokens: count(data.cacheWriteTokens, '缓存写入 Token'), outputTokens: count(data.outputTokens, '输出 Token'),
    totalTokens: count(data.totalTokens, '总 Token'), usageCount: count(data.usageCount, '用量记录数'),
    runMs: count(data.runMs, '运行时长'), toolCalls: count(data.toolCalls, '工具调用数'),
    toolFailures: count(data.toolFailures, '工具失败数'), failedTurns: count(data.failedTurns, '失败轮次'),
  }
}

function task(value: unknown) {
  const data = object(value, '任务')
  return {
    taskId: id(data.taskId, '任务 ID'), caseId: id(data.caseId, '任务 Case ID'), title: id(data.title, '任务标题'),
    state: oneOf(data.state, taskStates, '任务状态'), assigneeSessionId: optional(data.assigneeSessionId, '执行会话'),
    durationMs: data.durationMs === null ? null : count(data.durationMs, '任务周期'),
    waitMs: data.waitMs === null ? null : count(data.waitMs, '等待评审时长'),
    submissionCount: count(data.submissionCount, '提交次数'), reworkCount: count(data.reworkCount, '返工次数'),
    completedAt: data.completedAt == null ? undefined : timestamp(data.completedAt, '任务完成时间'),
  }
}

export function parseWorkUsage(value: unknown, query: UsageQuery) {
  const data = object(value, '运行统计')
  const since = timestamp(data.since, '统计开始时间')
  const until = timestamp(data.until, '统计结束时间')
  if (data.projectId !== query.projectId || data.caseId !== query.caseId || data.view !== query.view ||
    (query.sort && query.sort !== data.sort) || data.offset !== query.offset ||
    data.limit !== query.limit || Date.parse(since) !== Date.parse(query.since) || Date.parse(until) !== Date.parse(query.until)) {
    throw new UsageContractError('运行统计与所选项目、时间或分组不一致。')
  }
  const rows = array(data.rows, '统计分组').map(value => {
    const item = object(value, '分组记录')
    const key = text(item.id, '分组 ID')
    if (query.view === 'days' && !isValidRfc3339Timestamp(key + 'T00:00:00Z')) throw new UsageContractError('统计日期无效。')
    return {
      ...metrics(item), id: key, label: id(item.label, '分组名称'), modelId: optional(item.modelId, '模型'),
      completedCount: query.view === 'days' || query.view === 'cases' ? count(item.completedCount, '完成数') : undefined,
    }
  })
  const tasks = array(data.tasks, '任务列表').map(task)
  const total = count(data.total, '分组总数')
  const size = query.view === 'tasks' ? tasks.length : rows.length
  if (size > query.limit || size > Math.max(0, total - query.offset) || rows.length + tasks.length !== size ||
    (query.caseId && tasks.some(item => item.caseId !== query.caseId))) {
    throw new UsageContractError('运行统计明细与筛选范围不一致。')
  }
  return {
    projectId: query.projectId, view: query.view, since, until, summary: metrics(data.summary),
    taskCount: count(data.taskCount, '任务数'), completedCount: count(data.completedCount, '完成数'),
    submissionCount: count(data.submissionCount, '提交次数'), reworkCount: count(data.reworkCount, '返工次数'),
    rows, tasks, total, limit: query.limit, offset: query.offset,
  }
}

export type UsageReport = ReturnType<typeof parseWorkUsage>
export type UsageRow = UsageReport['rows'][number]
