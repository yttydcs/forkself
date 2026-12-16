import { useId, useState } from 'react'
import { Brain, Check, ChevronDown, CircleHelp, Clock3, Info, LoaderCircle, Terminal, X } from 'lucide-react'
import { summarizeTool, ToolCallCard } from './conversation-tools'
import type { ToolCallState, ToolTranscriptItem } from './conversation-tools'
import type { SessionStatus } from './types'
import { Tooltip } from './ui'
import './tool-call-group.css'

type ToolSummary = ReturnType<typeof summarizeTool>

function groupState(tools: readonly ToolSummary[]): ToolCallState {
  if (tools.some((tool) => tool.state === 'running')) return 'running'
  if (tools.some((tool) => tool.state === 'pending')) return 'pending'
  if (tools.some((tool) => tool.state === 'failed')) return 'failed'
  if (tools.some((tool) => tool.state === 'cancelled')) return 'cancelled'
  if (tools.some((tool) => tool.state === 'unknown')) return 'unknown'
  return 'completed'
}

const labels: Record<ToolCallState, string> = {
  running: '执行中', pending: '等待执行', completed: '已完成',
  failed: '有调用失败', cancelled: '有调用取消', unknown: '状态未确认',
}

function summarizeToolNames(tools: readonly ToolSummary[]): string {
  const uniqueNames = [...new Set(tools.map((tool) => tool.name).filter(Boolean))]
  if (!uniqueNames.length) return ''
  if (uniqueNames.length <= 3) return uniqueNames.join('、')
  return `${uniqueNames.slice(0, 3).join('、')} 等`
}

export function ToolCallGroup({ items, sessionStatus }: { items: readonly ToolTranscriptItem[]; sessionStatus: SessionStatus }) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  if (!items.length) return null

  const summaries = items.map((item) => summarizeTool(item, sessionStatus))
  const groupKeys = new Set(items.map((item) => item.groupKey).filter((key) => key !== undefined))
  if (items.length === 1 || groupKeys.size > 1) {
    return <>{items.map((item) => <ToolCallCard key={item.key} item={item} sessionStatus={sessionStatus} />)}</>
  }

  const toolSummaries = summaries.filter((summary) => summary.isTool)
  const activitySummaries = summaries.filter((summary) => !summary.isTool)
  const hasTools = toolSummaries.length > 0
  const state = groupState(summaries)
  const failed = summaries.some((summary) => summary.state === 'failed')

  let stateLabel: string
  if (hasTools) {
    if (state === 'running' && !toolSummaries.some((summary) => summary.state === 'running') && activitySummaries.some((summary) => summary.state === 'running')) {
      stateLabel = '思考中'
    } else if (state === 'unknown') {
      stateLabel = toolSummaries.some((summary) => summary.label === '状态未确认') ? '状态未确认' : '已调用'
    } else {
      stateLabel = labels[state]
    }
  } else {
    stateLabel = state === 'running' ? '思考中' : labels[state]
  }

  const baseNames = summarizeToolNames(hasTools ? toolSummaries : activitySummaries)
  const namesSummary = hasTools && activitySummaries.length > 0
    ? (baseNames ? `${baseNames} · 含思考` : '含思考')
    : baseNames
  const LeadIcon = hasTools ? Terminal : Brain
  const Icon = state === 'running'
    ? LoaderCircle
    : state === 'completed'
      ? Check
      : state === 'pending'
        ? Clock3
        : state === 'unknown'
          ? (stateLabel === '状态未确认' ? CircleHelp : Info)
          : X
  return (
    <section className={`tool-call-group tool-call-group-${state}`} aria-label={hasTools ? '工具调用组' : '思考过程组'}>
      <Tooltip side="above" align="start" content={summaries.map((summary) => summary.name).join(' · ')}>
        <button className="tool-call-group-summary" type="button" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded((value) => !value)}>
          <LeadIcon size={14} aria-hidden="true" />
          <strong>{hasTools ? `工具调用 · ${toolSummaries.length} 项` : `思考过程 · ${items.length} 项`}</strong>
          {namesSummary ? <span className="tool-call-group-names">{namesSummary}</span> : null}
          <span className="tool-call-group-status">
            {failed && state !== 'failed' ? <span className="tool-call-group-failure">有失败</span> : null}
            <span className="tool-call-group-state"><Icon size={12} aria-hidden="true" />{stateLabel}</span>
          </span>
          <ChevronDown className="tool-call-group-chevron" size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <div id={contentId} className="tool-call-group-content" hidden={!expanded}>
        {expanded ? items.map((item) => <ToolCallCard key={item.key} item={item} sessionStatus={sessionStatus} />) : null}
      </div>
    </section>
  )
}
