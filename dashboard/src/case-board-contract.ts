import { createContractValidators, isValidRfc3339Timestamp } from './shared/contract-validators'

const { asObject: object, asBoolean: flag, asIdentifier: id, asOptionalString: optional, asNonNegativeInt: count,
  asSafeInteger: integer, asArray: array, asOneOf: oneOf } = createContractValidators(message => new Error(message))

export const priorities = ['P0', 'P1', 'P2', 'P3'] as const
const statuses = ['open', 'active', 'paused', 'succeeded', 'canceled'] as const
export const boardCaseStatusLabels = { open: '待启动', active: '进行中', paused: '已暂停', succeeded: '已完成', canceled: '已取消' }
export const taskStates = ['open', 'working', 'in_review', 'changes_requested', 'done', 'canceled'] as const
const reviewStates = ['pending', 'approved', 'changes_requested', 'superseded'] as const
const activityKinds = ['task.completed', 'task.accepted', 'task.submitted', 'task.fixed', 'review.changes_requested',
  'case.created', 'case.pause', 'case.resume', 'case.cancel', 'case.finalize'] as const

function timestamp(value: unknown, label: string) {
  const text = id(value, label)
  if (!isValidRfc3339Timestamp(text)) throw new Error(label + '无效。')
  return text
}

function activity(value: unknown) {
  const item = object(value, '项目动态')
  return {
    id: id(item.id, '动态 ID'), caseId: id(item.caseId, 'Case ID'), caseTitle: id(item.caseTitle, 'Case 标题'),
    kind: oneOf(item.kind, activityKinds, '动态类型'), title: id(item.title, '动态标题'), at: timestamp(item.at, '动态时间'),
    taskId: optional(item.taskId, '任务 ID'), sessionId: optional(item.sessionId, '会话 ID'),
  }
}

export type ProjectActivity = ReturnType<typeof activity>

export type BudgetInput = { scope: 'user' | 'project' } & (
  | { reset: true }
  | { maxSessions: number; foregroundReserve: number; maxPerAccount: number }
)
export type CaseAllocation = { priority: typeof priorities[number]; maxSessions: number }
export type NewWorkCase = CaseAllocation & { projectId: string; title: string; objective: string; ownerSessionId?: string; ownerResidentId?: string; workspaceId?: string; parentCaseId?: string }
export type CaseCommand = { expectedVersion: number } & (
  | { action: 'configure' } & CaseAllocation
  | { action: 'pause' | 'resume' | 'finalize' | 'cancel'; reason?: string }
  | { action: 'assign_owner' | 'add_session'; sessionId: string }
  | { action: 'assign_owner'; ownerResidentId: string }
)
export type NewTask = { title: string; acceptance?: string; assigneeSessionId?: string; reviewers?: { key: string; sessionId: string }[]; dependsOn?: string[] }
export type TaskCommand = { expectedVersion: number } & ({ action: 'assign'; sessionId: string } | { action: 'cancel'; reason: string })
export type ReassignReview = { assignmentRev: number; sessionId: string; reason: string }

function limit(value: unknown) {
  const data = object(value, 'Session 预算')
  const maxSessions = count(data.maxSessions, '最大并发数')
  return {
    defaultMaxSessions: integer(data.defaultMaxSessions, '默认并发数', 0, 1024), configured: flag(data.configured, '自定义预算'),
    maxSessions, maxPerAccount: count(data.maxPerAccount, '单账号上限'), foregroundReserve: integer(data.foregroundReserve, '前台预留', 0, Math.max(0, maxSessions - 1)),
    running: count(data.running, '运行数量'), queued: count(data.queued, '排队数量'),
  }
}

export function parseBudget(value: unknown) {
  const data = object(value, 'Session 预算')
  return { user: limit(data.user), project: limit(data.project) }
}

function parseBoardCase(value: unknown) {
  const data = object(value, 'Case')
  const updatedAt = timestamp(data.updatedAt, 'Case 更新时间')
  const taskCount = count(data.taskCount, '任务数')
  const doneCount = integer(data.doneCount, '完成数', 0, taskCount)
  const hasProgress = data.mainTaskCount !== undefined || data.mainDoneCount !== undefined || data.fixedCount !== undefined
  const mainTaskCount = hasProgress ? integer(data.mainTaskCount, '主任务数', 0, taskCount) : undefined
  const progress = mainTaskCount === undefined ? undefined : {
    mainTaskCount, mainDoneCount: integer(data.mainDoneCount, '主任务完成数', 0, Math.min(mainTaskCount, doneCount)),
    fixedCount: integer(data.fixedCount, '已修复数', 0, Math.min(taskCount - mainTaskCount, doneCount)),
  }
  if (progress && progress.mainDoneCount + progress.fixedCount !== doneCount) throw new Error('主任务与修复完成数不一致。')
  return {
    id: id(data.id, 'Case ID'), projectId: id(data.projectId, '项目 ID'), creatorId: id(data.creatorId, '创建人'),
    title: id(data.title, 'Case 标题'), objective: id(data.objective, '目标'),
    priority: oneOf(data.priority, priorities, '优先级'), maxSessions: integer(data.maxSessions, '并发上限', 0, 128),
    version: integer(data.version, 'Case 版本', 1), status: oneOf(data.status, statuses, 'Case 状态'),
    ownerResidentId: optional(data.ownerResidentId, '负责人分身 ID'), ownerSessionId: optional(data.ownerSessionId, '负责人'), sourceSessionId: optional(data.sourceSessionId, '发起会话'),
    sessionIds: ids(data.sessionIds, '参与会话'),
    workspaceId: optional(data.workspaceId, '工作区'), parentCaseId: optional(data.parentCaseId, '父 Case'),
    taskCount, doneCount, ...progress,
    running: count(data.running, '运行数量'), queued: count(data.queued, '排队数量'),
    queueReason: optional(data.queueReason, '排队原因'), updatedAt,
  }
}

export function parseCaseBoard(value: unknown, projectId: string) {
  const data = object(value, 'Case 看板')
  const cases = array(data.cases ?? [], 'Case 列表').map(parseBoardCase)
  if (cases.some(item => item.projectId !== projectId)) throw new Error('看板包含其他项目的 Case。')
  const recent = data.recent === undefined ? undefined : array(data.recent, '项目时间线').map(activity)
  if (recent?.length) {
    const caseIds = new Set(cases.map(item => item.id))
    if (recent.some(event => !caseIds.has(event.caseId))) throw new Error('项目时间线包含看板外的 Case。')
    if (new Set(recent.map(event => event.id)).size !== recent.length) throw new Error('项目动态 ID 重复。')
  }
  return { cases, budget: parseBudget(data.budget), ...(recent && { recent }) }
}

function ids(value: unknown, label: string) {
  return array(value ?? [], label).map(item => id(item, label))
}

export function parseBoardDetail(value: unknown) {
  const data = object(value, 'Case 详情')
  return {
    case: parseBoardCase(data.case),
    sessions: array(data.sessions ?? [], '参与会话').map(item => id(object(item, '参与会话').sessionId, '会话 ID')),
    tasks: array(data.tasks ?? [], '任务').map(item => {
      const task = object(item, '任务')
      return {
        id: id(task.id, '任务 ID'), title: id(task.title, '任务标题'), acceptance: optional(task.acceptance, '验收要求'),
        ...(task.createdAt != null && { createdAt: timestamp(task.createdAt, '任务创建时间') }),
        ...(task.updatedAt != null && { updatedAt: timestamp(task.updatedAt, '任务更新时间') }),
        assigneeSessionId: optional(task.assigneeSessionId, '执行人'), state: oneOf(task.state, taskStates, '任务状态'),
        version: integer(task.version, '任务版本', 1), dependsOn: ids(task.dependsOn, '依赖任务'),
        currentSubmissionId: optional(task.currentSubmissionId, '当前提交'), originReviewId: optional(task.originReviewId, '来源复查'),
        reviewers: array(task.reviewers ?? [], '复查人').map(entry => {
          const reviewer = object(entry, '复查人')
          return { key: id(reviewer.key, '复查类型'), sessionId: id(reviewer.sessionId, '复查会话') }
        }),
      }
    }),
    submissions: array(data.submissions ?? [], '提交列表').map(item => {
      const sub = object(item, '提交')
      return {
        id: id(sub.id, '提交 ID'), taskId: id(sub.taskId, '任务 ID'), revision: integer(sub.revision, '提交版本', 1),
        artifactRef: id(sub.artifactRef, '成果引用'), summary: id(sub.summary, '提交说明'),
        ...(sub.createdAt != null && { createdAt: timestamp(sub.createdAt, '提交时间') }),
        submittedBy: id(sub.submittedBy, '提交人'), resolves: ids(sub.resolves, '已处理问题'),
      }
    }),
    reviews: array(data.reviews ?? [], '复查列表').map(item => {
      const review = object(item, '复查')
      return {
        id: id(review.id, '复查 ID'), taskId: id(review.taskId, '任务 ID'), submissionId: id(review.submissionId, '提交 ID'),
        key: id(review.key, '复查类型'), originalSessionId: id(review.originalSessionId, '原复查人'),
        assignedSessionId: id(review.assignedSessionId, '当前复查人'), assignmentRev: integer(review.assignmentRev, '指派版本', 1),
        status: oneOf(review.status, reviewStates, '复查状态'), summary: optional(review.summary, '复查结论'),
        ...(review.updatedAt != null && { updatedAt: timestamp(review.updatedAt, '复查更新时间') }),
      }
    }),
  }
}

export type CaseBoardData = ReturnType<typeof parseCaseBoard>
export type BoardCase = ReturnType<typeof parseBoardCase>
export type BoardDetail = ReturnType<typeof parseBoardDetail>

export function isFinished(item: BoardCase) {
  return item.status === 'succeeded' || item.status === 'canceled'
}
