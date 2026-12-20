import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ChartColumn, ChevronRight, FolderKanban, History, ListChecks, SquarePen, UsersRound } from 'lucide-react'
import type { PlatformApi } from './api'
import type { Project, ResidentAgent, Session } from './types'
import { Button, Modal, Notice, time } from './ui'
import { groupWorkSessions, useWorkOverview } from './use-work-overview'
import { CompletionChart, Distribution } from './work-overview-charts'
import { WorkOverviewQuestion } from './work-overview-question'
import type { OpenPlacement, Resource } from './workspace-state'
import './work-overview.css'

type WorkOverviewProps = {
  api: PlatformApi
  active: boolean
  projects: readonly Project[]
  sessions: readonly Session[]
  residents: readonly ResidentAgent[]
  actions?: ReactNode
  dragHandle?: ReactNode
  open: (resource: Resource, placement?: OpenPlacement) => void
}
type Detail = { kind: 'sessions'; projectId?: string; others: boolean } | { kind: 'completed'; hour?: number }
const sessionProject = (session: Session) => session.projectId === 'personal' ? '' : session.projectId ?? ''
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const palette = ['var(--wo-blue)', 'var(--success)', 'var(--wo-amber)', 'var(--wo-purple)', 'var(--wo-teal)']

function Initial({ name, shade }: { name: string; shade: string }) {
  return <span className="wo-avatar" aria-hidden="true" title={name} style={{ color: shade }}>{Array.from(name)[0]}</span>
}

function EmptyProjects({ open }: Pick<WorkOverviewProps, 'open'>) {
  return <div className="wo-empty-projects">
    <div className="wo-project-mark" aria-hidden="true">
      <ChartColumn strokeWidth={1.75} />
      <FolderKanban strokeWidth={1.75} />
      <ListChecks strokeWidth={1.75} />
    </div>
    <p>发起协作后，项目进度会显示在这里。</p>
    <Button onClick={() => open({ kind: 'new' })}>
      <SquarePen size={16} aria-hidden="true" />新建对话
    </Button>
  </div>
}

export function WorkOverview({ api, active, projects, sessions, residents, actions, dragHandle, open }: WorkOverviewProps) {
  const { data, now, error, retry } = useWorkOverview(api, active)
  const { groups, running, memberCount } = useMemo(
    () => groupWorkSessions(sessions, residents, projects), [sessions, residents, projects])
  const [detail, setDetail] = useState<Detail>()
  const [limit, setLimit] = useState(50)
  const names = new Map(projects.map(p => [p.id, p.name]))
  const byProject = new Map(groups.map(g => [g.projectId, g]))
  const colors = new Map(groups.map((g, i) => [g.projectId, palette[i % palette.length]]))
  for (const item of data?.projects ?? []) {
    if (!colors.has(item.projectId)) colors.set(item.projectId, palette[colors.size % palette.length])
  }
  const color = (id: string) => colors.get(id) ?? 'var(--muted-foreground)'
  const name = (id: string) => names.get(id) ?? byProject.get(id)?.name ?? (id ? '项目' : '个人')
  const showSessions = (projectId?: string, others = false) => {
    setLimit(50)
    setDetail({ kind: 'sessions', projectId, others })
  }
  const showCompleted = (hour?: number) => setDetail({ kind: 'completed', hour })
  const visit = (resource: Resource) => {
    setDetail(undefined)
    open(resource)
  }
  const samples = groups.slice(0, 3).map(g => g.rows.find(row => row.member) ?? g.rows[0])
  for (const row of running) {
    if (samples.length === 3) break
    if (!samples.includes(row)) samples.push(row)
  }
  let activeRows = running
  if (detail?.kind === 'sessions') {
    if (detail.others) activeRows = groups.slice(2).flatMap(group => group.rows)
    else if (detail.projectId !== undefined) activeRows = byProject.get(detail.projectId)?.rows ?? []
  }
  const hour = detail?.kind === 'completed' ? detail.hour : undefined
  const completed = data?.completed.filter(item => hour === undefined ||
    Math.floor(new Date(item.completedAt).getHours() / 2) * 2 === hour) ?? []

  return <section className="work-overview" aria-label="工作总览">
    <header className="wo-header">
      {dragHandle}<h2>工作总览</h2><time dateTime={now.toISOString()}>{time(now.toISOString())}</time>
      <Button variant="quiet" size="sm" onClick={() => open({ kind: 'work-usage' })}><ChartColumn size={14} />运行统计</Button>
      <div>{actions}</div>
    </header>
    <div className="wo-scroll">
      <div className="wo-content">
        {error && <Notice tone="error">{error} <Button size="sm" onClick={retry}>重试</Button></Notice>}
        <h1>{memberCount ? `${memberCount} 位分身正在工作` : running.length ? `${running.length} 个会话正在运行` : '暂无运行中的会话'}</h1>
        <div className="work-overview-grid">
          <Distribution groups={groups} total={running.length} color={color} show={showSessions} />
          <CompletionChart data={data} now={now} color={color} error={error} show={showCompleted} />
          <section className="wo-card wo-assignment" aria-label="当前分工">
            <div className="wo-head"><h3>当前分工</h3>
              <button type="button" className="wo-link wo-secondary" onClick={() => showSessions()}>全部<ChevronRight size={13} /></button>
            </div>
            {samples.length ? <table>
              <thead><tr><th>{memberCount ? '分身' : '会话'}</th><th>项目</th><th>任务</th></tr></thead>
              <tbody>{samples.map(({ session, member }) => {
                const projectId = sessionProject(session)
                const label = member?.name || session.harnessId
                return <tr key={session.id}>
                  <td><button type="button" className="wo-link" title={label} onClick={() => visit({ kind: 'session', sessionId: session.id })}>
                    <Initial name={label} shade={color(projectId)} /><span className="wo-text">{label}</span>
                  </button></td>
                  <td title={name(projectId)}>{name(projectId)}</td>
                  <td><button type="button" className="wo-link" title={session.title} onClick={() => visit({ kind: 'session', sessionId: session.id })}>
                    <span className="wo-text">{session.title}</span>
                  </button></td>
                </tr>
              })}</tbody>
            </table> : <div className="wo-empty wo-empty-assignment">
              <span aria-hidden="true"><UsersRound size={26} strokeWidth={1.5} /></span>
              会话开始后显示分工
            </div>}
          </section>
        </div>
        <WorkOverviewQuestion api={api} active={active} projects={projects} />
        <div className="wo-head wo-project-heading">
          <h2>正在推进</h2>
          <Button variant="quiet" size="sm" onClick={() => showCompleted()} disabled={!data}>
            <History size={14} />完成记录<ChevronRight size={13} />
          </Button>
        </div>
        {data && (data.projects.length ? <div className="wo-projects">
          {data.projects.map(({ projectId, caseId, title, doneCount, taskCount, caseCount, latest }) => {
            const group = byProject.get(projectId)
            const members = group?.members ?? []
            const shade = color(projectId)
            return <article key={projectId} className="wo-card wo-project">
              <div className="wo-project-label">
                <button type="button" className="wo-link" title={name(projectId)} onClick={() => visit({ kind: 'project', projectId })}>
                  <i className="wo-dot" style={{ background: shade }} /><span className="wo-text">{name(projectId)}</span>
                </button>
                <div className="wo-people">
                  {members.slice(0, 4).map(m => <Initial key={m.id} name={m.name} shade={shade} />)}
                  {members.length > 4 && <span>+{members.length - 4}</span>}
                </div>
              </div>
              <h3><button type="button" className="wo-link" title={title} onClick={() => visit({ kind: 'case', projectId, caseId, title })}>
                <span className="wo-text">{title}</span>
              </button></h3>
              <div className="wo-meta">
                <span>{caseCount > 1 && `${caseCount} 个 Case · `}{taskCount ? `完成 ${doneCount} / ${taskCount} 项` : '尚未拆分任务'}</span>
                <button type="button" className="wo-link" onClick={() => showSessions(projectId)}>{group?.rows.length ?? 0} 个会话</button>
              </div>
              {taskCount > 0 && <progress aria-label={`${name(projectId)} 任务进度`} value={doneCount} max={taskCount} style={{ color: shade }} />}
              {latest && <button type="button" className="wo-link wo-latest" title={latest.title}
                onClick={() => visit({ kind: 'case', projectId, caseId: latest.caseId, ...(latest.caseId === caseId ? { title } : {}) })}>
                <span className="wo-text"><span>最近完成<time dateTime={latest.completedAt}>
                  {new Date(latest.completedAt).toDateString() === now.toDateString() ? clock.format(new Date(latest.completedAt)) : time(latest.completedAt)}
                </time></span>{latest.title}</span><ChevronRight size={14} />
              </button>}
            </article>
          })}
        </div> : <EmptyProjects open={open} />)}
      </div>
    </div>
    {active && detail?.kind === 'sessions' &&
      <Modal title={detail.others ? '其他会话' : detail.projectId === undefined ? '运行中的会话' : name(detail.projectId)}
        className="wo-modal" close={() => setDetail(undefined)} dismissOnBackdrop>
        <div className="wo-list">
          {activeRows.slice(0, limit).map(({session, member}) => <button type="button" className="wo-link" key={session.id}
            onClick={() => visit({ kind: 'session', sessionId: session.id })}>
            <Initial name={member?.name || session.harnessId} shade={color(sessionProject(session))} />
            <span><small>{member?.name || session.harnessId} · {name(sessionProject(session))}</small>{session.title}</span><ChevronRight size={15} />
          </button>)}
          {!activeRows.length && <p className="wo-empty">暂无运行中的会话</p>}
          {activeRows.length > limit && <Button variant="quiet" onClick={() => setLimit(limit + 50)}>查看更多</Button>}
        </div>
      </Modal>}
    {active && detail?.kind === 'completed' &&
      <Modal title={hour === undefined ? '今日完成记录' : `完成记录 · ${hour}:00–${hour + 2}:00`} close={() => setDetail(undefined)} dismissOnBackdrop>
        <div className="wo-list">
          {data && data.completed.length < data.total && <p>仅显示最近 {data.completed.length} 项中的记录</p>}
          {hour !== undefined && <Button variant="quiet" size="sm" onClick={() => showCompleted()}>查看今日全部</Button>}
          {completed.map(({ projectId, caseId, title, completedAt }, index) => <button type="button" className="wo-link" key={index}
            onClick={() => visit({ kind: 'case', projectId, caseId })}>
            <i className="wo-dot" style={{ background: color(projectId) }} />
            <span><small>{name(projectId)} · {clock.format(new Date(completedAt))}</small>{title}</span><ChevronRight size={15} />
          </button>)}
          {!completed.length && <p className="wo-empty">暂无完成记录</p>}
        </div>
      </Modal>}
  </section>
}
