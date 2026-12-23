import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { formatCaseDuration } from './case-dag'
import { isConfigurationRequest, type MessageInteraction } from './message-contract'
import { questionResponder, questionStages as stages } from './session-question'
import { time } from './ui'
import './work-overview-question.css'

const status = { resolved: '已回答', expired: '已过期', canceled: '已取消', superseded: '已被替代' }
type Handoff = { stage: keyof typeof stages; at: string; reason?: string }

function isHandoff(value: unknown): value is Handoff {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.stage === 'string' && Object.hasOwn(stages, row.stage) &&
    typeof row.at === 'string' && Number.isFinite(Date.parse(row.at)) &&
    (row.reason === undefined || typeof row.reason === 'string')
}

export function useQuestionClock(active = true) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    const tick = () => { if (!document.hidden) setNow(Date.now()) }
    const timer = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [active])
  return now
}

export function QuestionTime({ item }: { item: MessageInteraction }) {
  const now = useQuestionClock(item.status === 'open')
  return <QuestionHistory item={item} now={now} />
}

export function QuestionHistory({ item, now: clock }: { item: MessageInteraction; now: number }) {
  const now = item.status === 'open' ? clock : Date.parse(item.resolution?.resolvedAt ?? item.updatedAt)
  const history = item.details?.handoffs
  const transfers = Array.isArray(history) ? history.filter(isHandoff) : []
  const current = transfers.at(-1)
  const created = Date.parse(item.createdAt)
  const duration = (start: number, end = now) => formatCaseDuration(Math.max(0, end - start)) || '—'
  const stage = item.caseStage
  const configuration = isConfigurationRequest(item)
  const since = current && current.stage === stage ? Date.parse(current.at) : Date.parse(item.updatedAt) || created
  const owner = item.status !== 'open'
    ? [questionResponder(item), status[item.status]].filter(Boolean).join(' · ')
    : configuration ? '需本人确认' : stage === 'human' ? '等你回答' : stage ? stages[stage] + '处理中' : '待处理'
  const elapsed = '本级已用 ' + duration(since)
  return <details className="question-time">
    <summary title={elapsed}>
      {owner} · 累计 {duration(created)}<ChevronDown size={12} aria-hidden="true" />
    </summary>
    <div>
      <span>{time(item.createdAt)} {configuration ? '申请' : '提问'} · {elapsed}</span>
      {transfers.map(({ stage, at, reason }, index) => {
        const next = transfers[index + 1]
        return <div key={index}>
          <time dateTime={at}>{time(at)}</time> · {stages[stage]} · {duration(Date.parse(at), next ? Date.parse(next.at) : now)}
          {reason && <p>{reason}</p>}
        </div>
      })}
      {!current?.reason && item.escalationReason && <p>{item.escalationReason}</p>}
    </div>
  </details>
}
