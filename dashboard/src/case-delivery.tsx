import { useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import { ChevronRight, CircleCheck, CircleX, Eye, FileText, ShieldCheck } from 'lucide-react'
import { boardCaseStatusLabels, type BoardDetail } from './case-board-contract'
import { caseHistory } from './case-history'
import { CasePerson } from './case-person'
import type { Session } from './types'
import { time } from './ui'

type Props = {
  detail: BoardDetail
  sessions: ReadonlyMap<string, Session>
  openTask: (id: string, submissionId?: string) => void
}

function currentDeliveries(detail: BoardDetail) {
  const submissions = new Map(detail.submissions.map(sub => [sub.id, sub]))
  const results = new Map<string, BoardDetail['reviews']>()
  for (const review of detail.reviews) {
    if (review.status === 'superseded') continue
    const list = results.get(review.submissionId) ?? []
    list.push(review)
    results.set(review.submissionId, list)
  }
  return detail.tasks.flatMap(task => {
    if (task.state !== 'done' || task.originReviewId || !task.currentSubmissionId) return []
    const sub = submissions.get(task.currentSubmissionId)
    if (!sub || sub.taskId !== task.id) return []
    const reviews = results.get(sub.id) ?? []
    const approved = reviews.length > 0 && reviews.every(review => review.status === 'approved')
      && task.reviewers.every(person => reviews.some(review => review.key === person.key))
    const brief = [sub.summary, ...reviews.map(review => review.summary), task.acceptance]
      .find(text => text?.trim() && text.trim() !== task.title.trim())
    return [{ task, sub, approved, brief }]
  }).sort((a, b) => (b.sub.createdAt ? Date.parse(b.sub.createdAt) : 0) - (a.sub.createdAt ? Date.parse(a.sub.createdAt) : 0))
}

export function CaseDelivery({ detail, sessions, openTask }: Props) {
  const items = useMemo(() => currentDeliveries(detail), [detail])
  const [expanded, setExpanded] = useState(false)
  return <section className="cs-delivery" aria-label="交付与验收">
    <div className="cs-title">
      <h2>交付与验收</h2>
      {items.length > 3 && <button type="button" className="cs-expand" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : `查看全部 ${items.length} 项`}</button>}
    </div>
    {!items.length && <p>没有可查看的主任务提交记录。</p>}
    <div className="cs-deliveries">
      {(expanded ? items : items.slice(0, 3)).map(({ task, sub, approved, brief }) => <button type="button" key={sub.id}
        className="cs-deliverable" aria-haspopup="dialog" onClick={() => openTask(task.id, sub.id)}>
        <span className="cs-result"><span>{approved ? <ShieldCheck size={16} /> : <FileText size={16} />}</span>
          <small>{approved ? '复查通过' : '已提交'}</small></span>
        <strong>{task.title}</strong>
        {brief && <span className="cs-brief">{brief}</span>}
        <span className="cs-credit">
          <span>{sessions.get(sub.submittedBy)?.title || '会话不可用'}</span>
          {sub.createdAt && <time dateTime={sub.createdAt}>{time(sub.createdAt)}</time>}
          <span><Eye size={14} />查看</span>
        </span>
      </button>)}
    </div>
  </section>
}

export function CaseTimeline({ detail, sessions, openTask, openInfo, ownerName }: Props & {
  openInfo: () => void
  ownerName?: string
}) {
  const history = useMemo(() => caseHistory(detail), [detail])
  if (!history.rows.length) return <div className="wcm-empty">还没有提交或复查记录。</div>
  const canceled = detail.case.status === 'canceled'
  const EndIcon = canceled ? CircleX : CircleCheck
  return <ol className="cs-history" aria-label="Case 时间线" style={{ '--cs-rail': history.width + 'px' } as CSSProperties}>
    {history.rows.map(({ task, submission, sessionId, at, color, segments, offset }) => {
      const name = task ? sessions.get(sessionId ?? '')?.title
        : ownerName || sessions.get(detail.case.ownerSessionId ?? '')?.title
      const title = task ? task.title + (submission ? ` · 第 ${submission.revision} 轮` : task.originReviewId ? ' · 发现问题' : ' · 任务更新')
        : detail.case.title + ' · ' + boardCaseStatusLabels[detail.case.status]
      return <li key={submission ? 'sub:' + submission.id : task ? 'task:' + task.id : 'case'}>
        <button type="button" className="cs-event" aria-haspopup="dialog" style={{ '--cs-ink': color } as CSSProperties}
          onClick={() => task ? openTask(task.id, submission?.id) : openInfo()}>
          {at ? <time dateTime={at} title={(task ? '' : 'Case 更新时间 · ') + new Date(at).toLocaleString('zh-CN')}>{time(at)}</time> : <span className="cs-no-time">时间未记录</span>}
          <span className="cs-rail" aria-hidden="true">
            <svg viewBox={`0 0 ${history.width} 100`} preserveAspectRatio="none">
              {segments.map(({ path, color }) => <path key={path} d={path} stroke={color} />)}
            </svg>
            <span className={task ? 'cs-dot' : 'cs-end'} data-status={!task ? detail.case.status : undefined}
              style={{ left: offset * 100 + '%' }}>{!task && <EndIcon size={16} />}</span>
          </span>
          <span className="cs-description" title={title}>{title}</span>
          {name ? <CasePerson name={name} /> : <span className="cs-unknown">{task && '会话不可用'}</span>}
          <ChevronRight size={14} />
        </button>
      </li>
    })}
  </ol>
}
