import { useEffect, useMemo, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import type { Session, SessionEvent } from './types'
import { Tooltip } from './ui'

type Activity = { key: string; phase: 'waiting' | 'reasoning' | 'tool' | 'output' | 'opening' | 'permission' | 'paused'; label: string; startedAt?: number; detail?: string; animated: boolean }
const finalStates = new Set(['idle', 'closed', 'error', 'interrupted', 'disconnected'])

function timestamp(value?: string): number | undefined {
  const parsed = value ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function nativeState(data: Record<string, unknown>): string {
  return typeof data.status === 'string' ? data.status.replace(/[_-]/g, '').toLowerCase() : ''
}

export function conversationActivity(session: Session, events: readonly SessionEvent[], online: boolean, eventError: string | null, historyReady = true, starting = false, busy = false): Activity | null {
  if (!starting && !busy && !['running', 'opening', 'waiting_permission', 'disconnected'].includes(session.status)) return null
  if (['closed', 'closing', 'error', 'interrupted'].includes(session.status)) return null
  let turn = -1, running = -1, lastStatus: SessionEvent | undefined
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    if (event.type === 'user_message' || ['turn_started', 'turn_start'].includes(event.type)) turn = index
    if (event.type === 'status') {
      if (event.data?.status === 'running' && lastStatus?.data?.status !== 'running' && lastStatus?.data?.status !== 'waiting_permission') running = index
      lastStatus = event
    }
  }
  // An overview can confirm a new running turn before its events arrive. A
  // completed older transcript is not evidence that this new turn has ended.
  const awaitingTurn = lastStatus && finalStates.has(String(lastStatus.data?.status)) && lastStatus.sequence > (events[turn]?.sequence ?? 0)
  const startEvent = awaitingTurn ? undefined : events[turn >= 0 ? turn : running]
  const preparing = session.status === 'opening' || starting
  let stage = startEvent?.eventId ?? 'awaiting-turn'
  let startedAt = timestamp(startEvent?.createdAt)
  if (!historyReady) {
    stage = 'sync'
    startedAt = undefined
  } else if (preparing) {
    // A resumed session retains its creation time and previous transcript.
    // Keep the first opening snapshot stable as history and heartbeats arrive.
    stage = 'preparing'
    startedAt = session.status === 'opening' ? timestamp(session.updatedAt) : undefined
  } else if (busy && session.status === 'idle') {
    stage = 'submission'
    startedAt = undefined
  }
  const base = { key: `${session.id}:${stage}`, startedAt, animated: true }
  if (eventError) return { ...base, phase: 'paused', label: '消息同步中断', animated: false }
  if (!online || session.status === 'disconnected') return { ...base, phase: 'paused', label: '机器连接中断', animated: false }
  if (!historyReady) return { ...base, phase: 'waiting', label: '正在同步消息' }
  if (session.status === 'waiting_permission') return { ...base, phase: 'permission', label: '等待审批', animated: false }
  if (preparing) return { ...base, phase: 'opening', label: '正在准备' }

  const pending = new Map<string, { phase: 'reasoning' | 'tool'; sequence: number; detail?: string }>()
  let output = -1, finishedOutput = -1, lastTool = -1, failure = -1
  for (let index = awaitingTurn ? events.length : Math.max(0, turn >= 0 ? turn : running); index < events.length; index++) {
    const event = events[index], data = event.data ?? {}
    if (event.type === 'assistant_delta' && event.text) output = event.sequence
    if (event.type === 'assistant_message') finishedOutput = event.sequence
    if (event.type === 'error') failure = event.sequence
    if (event.type !== 'tool_call' && event.type !== 'tool_result') continue
    lastTool = event.sequence
    const kind = typeof data.type === 'string' ? data.type : ''
    if (kind === 'plan' || kind === 'contextCompaction') continue
    const id = typeof data.toolCallId === 'string' ? data.toolCallId : typeof data.id === 'string' ? data.id : event.eventId
    const state = nativeState(data)
    const ended = ['completed', 'succeeded', 'success', 'failed', 'error', 'cancelled', 'canceled', 'declined', 'rejected'].includes(state) || data.isError === true || kind === 'tool_execution_end' || (event.type === 'tool_result' && !['running', 'inprogress', 'pending'].includes(state) && data.sessionUpdate !== 'tool_call_update')
    if (ended) { pending.delete(id); continue }
    if (event.type === 'tool_call' || ['running', 'inprogress', 'pending'].includes(state) || kind === 'tool_execution_start') {
      const name = [data.title, data.toolName, data.name, event.text].find(value => typeof value === 'string' && value.trim())
      const phase = kind === 'reasoning' || !kind && pending.get(id)?.phase === 'reasoning' ? 'reasoning' : 'tool'
      pending.set(id, { phase, sequence: event.sequence, detail: phase === 'reasoning' ? undefined : typeof name === 'string' ? name.slice(0, 100) : undefined })
    }
  }
  const latest = [...pending.values()].at(-1)
  if (failure > Math.max(output, finishedOutput, lastTool)) return { ...base, phase: 'paused', label: '处理遇到问题', animated: false }
  if (output > finishedOutput && output > (latest?.sequence ?? -1) && output >= lastTool) return { ...base, phase: 'output', label: '正在输出' }
  if (latest) return { ...base, phase: latest.phase, label: latest.phase === 'reasoning' ? '思考中' : '正在执行', detail: latest.detail }
  return { ...base, phase: 'waiting', label: busy && session.status === 'idle' ? '正在处理' : '等待回复' }
}

export function activityElapsed(start: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  if (seconds < 60) return `${seconds}秒`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`
}

function ActivityIndicator({ activity }: { activity: Activity }) {
  const [startedAt] = useState(() => activity.startedAt ?? Date.now())
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!activity.animated) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [activity.animated])
  return <div className={`conversation-activity${activity.animated ? ' conversation-activity-live' : ''}`} data-phase={activity.phase}>
    {!activity.animated ? <CircleAlert size={14} aria-hidden="true" /> : null}
    <span className={`conversation-activity-label${activity.animated ? ' text-shimmer' : ''}`} role="status" aria-live="polite">{activity.label}</span>
    {activity.detail ? <Tooltip content={activity.detail}><span className="conversation-activity-detail">{activity.detail}</span></Tooltip> : null}
    {activity.animated ? <Tooltip content="本回合已等待时间"><span className="conversation-activity-elapsed" aria-hidden="true">{activityElapsed(startedAt, now)}</span></Tooltip> : null}
  </div>
}

export function ConversationActivity({ session, events, online, eventError, historyReady = true, starting = false, busy = false }: { session: Session; events: readonly SessionEvent[]; online: boolean; eventError: string | null; historyReady?: boolean; starting?: boolean; busy?: boolean }) {
  const activity = useMemo(() => conversationActivity(session, events, online, eventError, historyReady, starting, busy), [session, events, online, eventError, historyReady, starting, busy])
  return activity ? <ActivityIndicator key={activity.key} activity={activity} /> : null
}
