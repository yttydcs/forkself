import { ChevronRight, History } from 'lucide-react'
import type { BoardCase, ProjectActivity } from './case-board-contract'
import type { Session } from './types'
import { sessionName } from './case-person'
import { time } from './ui'

const verbs = {
  'case.created': '创建了 Case', 'case.pause': '暂停了 Case', 'case.resume': '恢复了 Case',
  'case.cancel': '取消了 Case', 'case.finalize': '完成了交付',
  'task.completed': '已完成', 'task.submitted': '已提交', 'task.accepted': '验收通过',
  'task.fixed': '确认修复', 'review.changes_requested': '提出修改',
} satisfies Record<ProjectActivity['kind'], string>

export function describeActivity(event: ProjectActivity) {
  return verbs[event.kind] + (event.kind.startsWith('case.') ? '' : ' ' + event.title)
}

type Props = {
  cases: readonly BoardCase[]
  recent?: readonly ProjectActivity[]
  sessions: ReadonlyMap<string, Session>
  residents: ReadonlyMap<string, string>
  openCase: (item: BoardCase) => void
}

export function ProjectCaseActivity({ cases, recent, sessions, residents, openCase }: Props) {
  const byId = new Map(cases.map(item => [item.id, item]))
  const today = new Date().toDateString()
  return <section className="cb-activity" aria-label="项目时间线">
    <div className="cb-events">
      {!recent?.length && <div className="cb-empty"><History size={18} />
        {recent ? '还没有项目动态' : '当前服务暂未提供项目动态'}
      </div>}
      {recent?.map(event => {
        const item = byId.get(event.caseId)
        if (!item) return null
        const session = event.sessionId && sessions.get(event.sessionId)
        const actor = session && sessionName(session, residents)
        const action = describeActivity(event)
        const at = new Date(event.at)
        const label = at.toDateString() === today
          ? at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : time(event.at)
        return <button key={event.id} type="button" className="cb-event" onClick={() => openCase(item)}>
          <time dateTime={event.at} title={at.toLocaleString('zh-CN')}>{label}</time>
          <span className="cb-event-mark" aria-hidden="true" />
          <span className="cb-event-text" title={[actor, action].filter(Boolean).join(' ')}>
            {actor && <strong>{actor}</strong>}{action}
          </span>
          <span className="cb-event-case" title={item.title}>{item.title}</span>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
      })}
    </div>
  </section>
}
