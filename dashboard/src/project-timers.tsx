import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { PlatformApi } from './api'
import type { ProjectTimer, ProjectTimerAction, ResidentAgent, Session } from './types'
import { Button, ConfirmDialog, Notice } from './ui'
import { errorMessage } from './use-platform'

export type ProjectTimerApi = Pick<PlatformApi, 'projectTimers' | 'changeProjectTimer'>
const statusLabels: Record<ProjectTimer['status'], string> = {
  active: '已启用', paused: '已暂停', canceled: '已取消', completed: '已触发', disabled: '目标或权限已失效',
}

function localTime(value: string) {
  return new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
}

export function ProjectTimers({ api, projectId, sessions, residentAgents, onOpenSession }: {
  api: ProjectTimerApi
  projectId: string
  sessions: Session[]
  residentAgents: readonly ResidentAgent[]
  onOpenSession?: (session: Session) => void
}) {
  const [items, setItems] = useState<ProjectTimer[]>([])
  const [pending, setPending] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cancel, setCancel] = useState<ProjectTimer | null>(null)
  const [revision, setRevision] = useState(0)
  const mutation = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    api.projectTimers(projectId, signal).then(result => {
      if (!signal.aborted) setItems(result)
    }).catch(caught => {
      if (!signal.aborted) setError(errorMessage(caught))
    }).finally(() => { if (!signal.aborted) setPending(false) })
    return () => {
      controller.abort()
      mutation.current?.abort()
    }
  }, [api, projectId, revision])

  async function change(item: ProjectTimer, action: ProjectTimerAction) {
    if (pending || mutation.current) return
    const controller = new AbortController()
    mutation.current = controller
    setPending(true)
    setError(null)
    try {
      const updated = await api.changeProjectTimer(projectId, item.id, action, controller.signal)
      if (controller.signal.aborted) return
      setItems(all => all.map(timer => timer.id === updated.id ? updated : timer))
      setCancel(null)
    } catch (caught) {
      if (!controller.signal.aborted) setError(errorMessage(caught))
    } finally {
      mutation.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  const sessionMap = useMemo(() => new Map(sessions.filter(session => (session.projectId ?? '') === projectId).map(session => [session.id, session])), [sessions, projectId])
  const agentNames = useMemo(() => new Map(residentAgents.map(agent => [agent.id, agent.name])), [residentAgents])
  return <section className="management-section" aria-label="我的定时任务">
    <div className="management-section-head">
      <div className="section-title-group"><h3>我的定时任务</h3></div>
      <Button size="sm" variant="quiet" disabled={pending} onClick={() => { setPending(true); setError(null); setRevision(value => value + 1) }}>
        <RefreshCw size={14} />刷新
      </Button>
    </div>
    <p className="muted-note">在对话里安排任务，可以继续原会话，也可以每次新开会话。时间按本地时区显示。</p>
    {error && !cancel ? <Notice tone="error">{error}</Notice> : null}
    {!items.length && !error ? <p className="muted-note" role="status">{pending ? '正在加载…' : '暂无定时任务。'}</p> : null}
    <div className="flat-list">
      {items.map(item => {
        const session = item.targetKind === 'session'
        const target = (session ? sessionMap.get(item.targetId)?.title : agentNames.get(item.targetId)) || item.targetId
        const lastSession = item.lastSessionId && sessionMap.get(item.lastSessionId)
        const mode = item.executionMode === 'child' ? '带交接材料的子会话' : item.executionMode === 'isolated' ? '独立会话' : session ? '唤醒原会话' : '唤醒分身'
        const canChange = item.status === 'active' || item.status === 'paused'
        return <article className="flat-row" key={item.id}>
          <div className="flat-row-main">
            <div className="flat-row-title">
              <strong>{target}</strong>
              <span className="muted-tag">{mode}</span>
              <span className="muted-tag">{statusLabels[item.status]}</span>
            </div>
            <p className="flat-row-sub">{item.message}</p>
            {item.context ? <details className="flat-row-sub"><summary>交接材料</summary>{item.context}</details> : null}
            {item.nextFireAt && item.cron ? <p className="flat-row-sub">下次触发 · {localTime(item.nextFireAt)}</p> : null}
            <p className="flat-row-sub">{item.at ? '单次 · ' + localTime(item.at) : '重复 · ' + item.cron + ' (' + (item.tz || 'UTC') + ')'}</p>
            {item.lastFiredAt ? <p className="flat-row-sub">上次触发 · {localTime(item.lastFiredAt)}</p> : null}
          </div>
          {canChange || (lastSession && onOpenSession) ? <div className="row-actions">
            {lastSession && onOpenSession ? <Button size="sm" variant="quiet" onClick={() => onOpenSession(lastSession)}>查看上次会话</Button> : null}
            {canChange ? <>
              <Button size="sm" disabled={pending} onClick={() => void change(item, item.status === 'active' ? 'pause' : 'resume')}>
                {item.status === 'active' ? '暂停' : '恢复'}
              </Button>
              <Button size="sm" disabled={pending} variant="quiet" onClick={() => { setError(null); setCancel(item) }}>取消任务</Button>
            </> : null}
          </div> : null}
        </article>
      })}
    </div>
    {cancel ? <ConfirmDialog
      title="取消这项定时任务？"
      description="以后不会再触发，已经开始的工作将继续执行。如需暂时停止，请选择暂停。"
      confirmLabel="确认取消" cancelLabel="返回" busy={pending} error={error}
      onCancel={() => { setCancel(null); setError(null) }} onConfirm={() => void change(cancel, 'cancel')}
    ><p className="flat-row-sub">{cancel.message}</p></ConfirmDialog> : null}
  </section>
}
