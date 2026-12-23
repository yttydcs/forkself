import { isFinished, type BoardDetail } from './case-board-contract'

type Task = BoardDetail['tasks'][number]
type Submission = BoardDetail['submissions'][number]
type Review = BoardDetail['reviews'][number]
type Segment = { color: string; path: string }
type Entry = {
  task?: Task
  submission?: Submission
  sessionId?: string
  at?: string
  lane: number
  segments: Segment[]
}
type Branch = {
  source?: Review
  lastSubmission?: Submission
  rows: number[]
}

const main = 'var(--cs-blue)'
const branchColors = ['var(--cs-violet)', 'var(--cs-teal)', 'var(--cs-amber)', 'var(--cs-rose)']
const position = (lane: number) => 10 + 22 * lane

export function caseHistory(detail: BoardDetail) {
  const tasks = new Map(detail.tasks.map(task => [task.id, task]))
  const reviews = new Map(detail.reviews.map(review => [review.id, review]))
  const events: Entry[] = []
  const submitted = new Set<string>()
  const resolved = new Map<string, Submission>()
  function append(task: Task, submission?: Submission) {
    // A repair by the original executor can be included in the parent's next submission
    // without ever receiving a submission of its own. In that case show its discovery.
    const at = submission ? submission.createdAt : task.originReviewId ? task.createdAt : task.updatedAt
    const sessionId = submission ? submission.submittedBy : task.originReviewId
      ? reviews.get(task.originReviewId)?.assignedSessionId : task.assigneeSessionId
    events.push({ task, submission, at, sessionId, lane: 0, segments: [] })
  }
  for (const sub of detail.submissions) {
    const task = tasks.get(sub.taskId)
    if (!task) continue
    submitted.add(task.id)
    append(task, sub)
    for (const id of sub.resolves) {
      // A submission can claim a repair while the reviewer is still checking it.
      const repair = tasks.get(id)
      if (repair?.state !== 'done' || !repair.originReviewId || reviews.get(repair.originReviewId)?.taskId !== task.id) continue
      if ((resolved.get(id)?.revision ?? 0) < sub.revision) resolved.set(id, sub)
    }
  }
  for (const task of tasks.values()) {
    if (!submitted.has(task.id) && (task.originReviewId || task.state === 'done')) append(task)
  }
  if (isFinished(detail.case)) events.push({ at: detail.case.updatedAt, lane: 0, segments: [] })
  const timestamp = (entry: Entry) => entry.at ? Date.parse(entry.at) : Infinity
  events.sort((a, b) => timestamp(a) - timestamp(b) || Number(!a.task) - Number(!b.task)
    || (a.task?.id === b.task?.id ? (a.submission?.revision ?? 0) - (b.submission?.revision ?? 0) : 0))

  const index = new Map<string, number>()
  const branches = new Map<string, Branch>()
  const firstUnknown = events.findIndex(event => !event.at)
  const last = firstUnknown < 0 ? events.length - 1 : firstUnknown - 1
  events.forEach((entry, i) => {
    if (entry.submission) index.set(entry.submission.id, i)
    if (i <= last) entry.segments.push({ color: main, path: `M10 ${i === 0 ? 50 : -1} V${i === last ? 50 : 101}` })
    const { task } = entry
    if (!task?.originReviewId) return
    const source = reviews.get(task.originReviewId)
    const lastSubmission = resolved.get(task.id)
    const key = JSON.stringify([task.originReviewId, lastSubmission?.id])
    const branch = branches.get(key) ?? { source, lastSubmission, rows: [] as number[] }
    branch.rows.push(i)
    branches.set(key, branch)
  })

  // Only explicit origin and resolves links join the main line. Bound simultaneous
  // rails so densely overlapping repairs can still be read on a phone.
  const ends: number[] = []
  let extra = false
  for (const { source, lastSubmission, rows } of branches.values()) {
    const start = source && index.get(source.submissionId)
    const finish = lastSubmission && index.get(lastSubmission.id)
    const first = rows[0]
    const final = rows[rows.length - 1]
    const from = start !== undefined && start < first && events[start].task?.id === source?.taskId ? start : first
    const to = finish !== undefined && finish > final && finish <= last ? finish : final
    let slot = ends.findIndex(end => end <= from)
    if (slot < 0) slot = ends.length
    if (slot >= branchColors.length || final > last) {
      extra = true
      for (const i of rows) events[i].lane = -1
      continue
    }
    ends[slot] = to
    const color = branchColors[slot]
    const lane = slot + 1
    const x = position(lane)
    for (const i of rows) events[i].lane = lane
    for (let i = from; i <= to; i++) {
      let path = `M${x} ${i === from ? 50 : -1} V${i === to ? 50 : 101}`
      if (i === from && from < first) path = `M10 50 C10 84 ${x} 64 ${x} 101`
      if (i === to && to > final) path = `M${x} -1 C${x} 36 10 16 10 50`
      events[i].segments.push({ color, path })
    }
  }
  const lanes = ends.length + Number(extra)
  const width = position(lanes) + 10
  return { width, rows: events.map(entry => ({
    ...entry,
    color: entry.lane === 0 ? main : branchColors[entry.lane - 1] ?? 'var(--muted-foreground)',
    offset: position(entry.lane < 0 ? lanes : entry.lane) / width,
  })) }
}
