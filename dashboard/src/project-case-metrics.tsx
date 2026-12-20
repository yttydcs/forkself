import { useState } from 'react'
import type { ReactNode } from 'react'
import { Check, ChevronRight, Clock3, HelpCircle } from 'lucide-react'
import type { PlatformApi } from './api'
import type { BoardCase } from './case-board-contract'
import { CaseAvatar, sessionName } from './case-person'
import { Modal } from './ui'
import type { Project, Session } from './types'
import { ProjectQuestions } from './work-overview-question'

type Props = {
  api: PlatformApi
  project: Project
  cases?: readonly BoardCase[]
  sessions: ReadonlyMap<string, Session>
  residents: ReadonlyMap<string, string>
  onOpenSession: (id: string) => void
}

function Metric({ label, value, chart, open, hint }: {
  label: string; value: ReactNode; chart: ReactNode; open?: () => void; hint?: string
}) {
  const content = <>
    <span className="cb-metric-label">{label}{open && <ChevronRight size={13} />}</span>
    <span className="cb-metric-row"><strong>{value}</strong>{chart}</span>
  </>
  return open
    ? <button type="button" className="cb-metric" title={hint} onClick={open} aria-haspopup="dialog">{content}</button>
    : <div className="cb-metric" title={hint}>{content}</div>
}

function RunningSessions({ sessions, residents, cases, onOpenSession }: Pick<Props, 'sessions' | 'residents' | 'cases' | 'onOpenSession'>) {
  const [open, setOpen] = useState(false)
  const running = Array.from(sessions.values()).filter(s => s.status === 'running' && !s.archivedAt && !s.hibernated && !s.platformArchived)
  const caseNames = new Map<string, string>()
  if (open) {
    for (const item of cases ?? []) {
      caseNames.set(item.id, item.title)
      for (const id of item.sessionIds ?? []) if (!caseNames.has(id)) caseNames.set(id, item.title)
    }
  }
  return <>
    <Metric label="运行中会话" open={running.length ? () => setOpen(true) : undefined}
      value={<>{running.length}<span className="cb-avatars">
        {running.slice(0, 3).map(session => <CaseAvatar key={session.id} name={sessionName(session, residents)} />)}
      </span></>}
      chart={<span className="cb-session-dots" aria-hidden="true">
        {Array.from({ length: 18 }, (_, i) => <i key={i} className={i < running.length ? 'is-running' : ''} />)}
      </span>} />
    {open && <Modal title={'运行中会话 · ' + running.length} close={() => setOpen(false)} dismissOnBackdrop>
      <div className="dialog-body cb-session-list">
        {!running.length && <p>当前没有运行中的会话。</p>}
        {running.map(session => {
          const name = sessionName(session, residents)
          const related = (session.caseId && caseNames.get(session.caseId)) || caseNames.get(session.id)
          return <button type="button" key={session.id} onClick={() => { setOpen(false); onOpenSession(session.id) }}>
            <CaseAvatar name={name} />
            <span><strong>{name}</strong>
              <small>{[session.title !== name && session.title, related, session.harnessId].filter(Boolean).join(' · ')}</small>
            </span>
            <ChevronRight size={15} />
          </button>
        })}
      </div>
    </Modal>}
  </>
}

export function ProjectCaseMetrics({ api, project, cases, children, ...rest }: Props & { children: ReactNode }) {
  let done = 0, tasks = 0
  let hasMain = cases !== undefined
  for (const item of cases ?? []) {
    if (item.mainTaskCount == null || item.mainDoneCount == null) hasMain = false
    else {
      done += item.mainDoneCount
      tasks += item.mainTaskCount
    }
  }
  return <div className="cb-metrics" role="group" aria-label="项目概况">
    {children}
    <RunningSessions cases={cases} {...rest} />
    <Metric label="已完成主任务" value={hasMain ? <>{done}<small>/ {tasks}</small></> : '—'}
      hint={hasMain ? '不含修复任务和已取消任务' : undefined}
      chart={<span aria-hidden="true" className="cb-segments"><i style={{ width: (tasks ? done / tasks * 100 : 0) + '%' }} /></span>} />
    <ProjectQuestions api={api} project={project}>{({ count, limited, error, open }) =>
      <Metric label="等你确认" open={open} hint={error ? '加载失败，' + error : limited ? '仅统计最近 200 条待处理消息' : '已转交给你的业务问题'}
        value={count == null || limited && !count ? '—' : String(count) + (limited ? '+' : '')}
        chart={error || count == null || limited && !count ? <HelpCircle className="cb-question" /> : count
          ? <Clock3 className="cb-question is-pending" /> : <Check className="cb-question is-clear" />} />
    }</ProjectQuestions>
  </div>
}
