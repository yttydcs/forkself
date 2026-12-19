import { createContractValidators, isValidRfc3339Timestamp } from './shared/contract-validators'

const { asObject, asArray, asIdentifier, asSafeInteger } = createContractValidators(message => new Error(message))

function completion(value: unknown) {
  const data = asObject(value, '任务记录')
  const completedAt = asIdentifier(data.completedAt, '完成时间')
  if (!isValidRfc3339Timestamp(completedAt)) throw new Error('任务完成时间无效。')
  return { caseId: asIdentifier(data.caseId, 'Case ID'), title: asIdentifier(data.title, '任务标题'), completedAt }
}

export function parseWorkOverview(value: unknown) {
  const data = asObject(value, '工作总览')
  const projects = asArray(data.projects, '活跃项目').map(value => {
    const item = asObject(value, '项目进度')
    const taskCount = asSafeInteger(item.taskCount, '任务数', 0)
    return {
      projectId: asIdentifier(item.projectId, '项目 ID'), caseId: asIdentifier(item.caseId, 'Case ID'),
      title: asIdentifier(item.title, 'Case 标题'), caseCount: asSafeInteger(item.caseCount, 'Case 数', 1),
      taskCount, doneCount: asSafeInteger(item.doneCount, '完成数', 0, taskCount),
      latest: item.latest == null ? undefined : completion(item.latest),
    }
  })
  if (new Set(projects.map(item => item.projectId)).size !== projects.length) throw new Error('工作总览中的项目重复。')
  const completed = asArray(data.completed, '今日完成').map(value => ({
    ...completion(value), projectId: asIdentifier(asObject(value, '任务记录').projectId, '项目 ID'),
  }))
  return { projects, completed, total: asSafeInteger(data.total, '今日完成总数', completed.length) }
}

export type WorkOverviewData = ReturnType<typeof parseWorkOverview>
