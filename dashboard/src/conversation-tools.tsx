import { Brain, Check, ChevronDown, CircleHelp, Clock3, Info, ListTodo, LoaderCircle, Minimize2, Terminal, X } from 'lucide-react'
import type { SessionEvent, SessionStatus } from './types'
import { Tooltip } from './ui'

export type ToolTranscriptItem = { key: string; role: 'detail'; text: string; event: SessionEvent; events: SessionEvent[]; groupKey?: string; turnKey?: string }
export type ToolCallState = 'running' | 'pending' | 'completed' | 'failed' | 'cancelled' | 'unknown'

function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) }
function string(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value : undefined }

export function toolCallIdentity(event: SessionEvent): string | undefined {
  return string(event.data?.toolCallId) ?? string(event.data?.id)
}

function readable(value: unknown, depth = 0): string {
  if (value === undefined || value === null || depth > 6) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((part) => readable(part, depth + 1)).filter(Boolean).join('\n')
  if (record(value)) {
    if (typeof value.text === 'string') return value.text
    if (value.content !== undefined) return readable(value.content, depth + 1)
  }
  return JSON.stringify(value, null, 2)
}

const nativeNames: Record<string, string> = {
  commandExecution: '执行命令',
  fileChange: '修改文件',
  mcpToolCall: 'MCP 工具',
  webSearch: '搜索网页',
  imageView: '查看图片',
  reasoning: '思考',
  plan: '制定计划',
  contextCompaction: '压缩上下文',
}

function mergedData(item: ToolTranscriptItem): Record<string, unknown> {
  const merged: Record<string, unknown> = Object.create(null)
  for (const event of item.events) {
    const data = event.data
    if (!record(data)) continue
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) merged[key] = value
    }
  }
  return merged
}

function isToolData(data: Record<string, unknown>): boolean {
  return !['reasoning', 'plan', 'contextCompaction'].includes(string(data.type) ?? '')
}

export function isToolItem(item: ToolTranscriptItem): boolean {
  return isToolData(mergedData(item))
}

function summarizeData(item: ToolTranscriptItem, sessionStatus: SessionStatus, data: Record<string, unknown>) {
  const first = item.events[0]
  const last = item.events.at(-1)!
  const type = string(data.type) ?? ''
  const isTool = isToolData(data)
  const name = string(data.title) ?? string(data.toolName) ?? string(data.name) ?? string(data.tool) ?? (Object.hasOwn(nativeNames, type) ? nativeNames[type] : undefined) ?? string(first.text) ?? (first.type === 'tool_call' ? '工具调用' : '工具结果')
  const nativeStatus = string(data.status)?.replace(/[_-]/g, '').toLowerCase()
  const isError = data.isError === true || (record(data.result) && data.result.isError === true) || (typeof data.exitCode === 'number' && data.exitCode !== 0)
  let state: ToolCallState = 'unknown'
  if (isError || nativeStatus === 'failed' || nativeStatus === 'error') state = 'failed'
  else if (['cancelled', 'canceled', 'declined', 'rejected'].includes(nativeStatus ?? '')) state = 'cancelled'
  else if (['completed', 'succeeded', 'success'].includes(nativeStatus ?? '')) state = 'completed'
  else if (nativeStatus === 'pending') state = 'pending'
  else if (['inprogress', 'running'].includes(nativeStatus ?? '') || type === 'tool_execution_start') state = 'running'
  else if (type === 'tool_execution_end' || (last.type === 'tool_result' && data.sessionUpdate !== 'tool_call_update')) state = 'completed'
  const noLongerRunning = (state === 'running' || state === 'pending') && !['running', 'waiting_permission', 'opening'].includes(sessionStatus)
  if (sessionStatus === 'idle' && state === 'pending' && data.name === 'ask_question' && data.sessionUpdate === 'tool_call_update') {
    return { name, isTool, state: 'unknown' as const, label: '已提问' }
  }
  const label = noLongerRunning ? '状态未确认' : ({ running: type === 'reasoning' ? '思考中' : '执行中', pending: '等待执行', completed: '已完成', failed: '失败', cancelled: '已取消', unknown: last.type === 'tool_call' ? '已调用' : '已更新' } as const)[state]
  return { name, isTool, state: noLongerRunning ? 'unknown' as const : state, label }
}

export function summarizeTool(item: ToolTranscriptItem, sessionStatus: SessionStatus) {
  return summarizeData(item, sessionStatus, mergedData(item))
}

function firstReadable(...values: unknown[]): string {
  for (const value of values) {
    const text = readable(value)
    if (text.trim()) return text
  }
  return ''
}

export function describeTool(item: ToolTranscriptItem, sessionStatus: SessionStatus) {
  const data = mergedData(item)
  const summary = summarizeData(item, sessionStatus, data)
  const inputValue = data.rawInput ?? data.args ?? data.arguments ?? data.input ?? data.command ?? data.changes ?? data.query
  const input = readable(inputValue)
  const truncated = data.truncated === true
  const rawOutput = firstReadable(
    data.rawOutput,
    data.result,
    data.aggregatedOutput,
    data.output,
    data.content,
    ...(summary.isTool ? [] : [data.summary, data.text]),
  )
  const output = rawOutput || (truncated ? string(data.details) ?? '' : '')
  const inputSummary = record(inputValue) ? [inputValue.command, inputValue.path, inputValue.filePath, inputValue.file_path, inputValue.query, inputValue.url, inputValue.pattern].find((value) => string(value)) : undefined
  const preview = (rawOutput || (truncated ? '输出较大已截断' : '') || string(inputSummary) || input).trim().replace(/\s+/g, ' ').slice(0, 240)
  const activityType = string(data.type) ?? ''
  return { ...summary, activityType, input, output, preview, raw: JSON.stringify(item.events.map(({ type, text, data }) => ({ type, text, data })), null, 2) }
}

function ActivityKindIcon({ activityType }: { activityType: string }) {
  if (activityType === 'reasoning') return <Brain size={14} aria-hidden="true" />
  if (activityType === 'plan') return <ListTodo size={14} aria-hidden="true" />
  if (activityType === 'contextCompaction') return <Minimize2 size={14} aria-hidden="true" />
  return <CircleHelp size={14} aria-hidden="true" />
}

export function ToolCallCard({ item, sessionStatus }: { item: ToolTranscriptItem; sessionStatus: SessionStatus }) {
  const tool = describeTool(item, sessionStatus)
  const Icon = tool.state === 'running'
    ? LoaderCircle
    : tool.state === 'completed'
      ? Check
      : tool.state === 'failed' || tool.state === 'cancelled'
        ? X
        : tool.state === 'pending'
          ? Clock3
          : tool.label === '状态未确认'
            ? CircleHelp
            : Info
  const outputHeading = tool.isTool ? '输出' : tool.activityType === 'reasoning' ? '思考内容' : '内容'
  return (
    <section className={`tool-call-card tool-call-${tool.state}`} aria-label={`${tool.isTool ? '工具' : '活动'}：${tool.name}`}>
      <details className="tool-call-details">
        <summary className="tool-call-heading">
          {tool.isTool ? <Terminal size={14} aria-hidden="true" /> : <ActivityKindIcon activityType={tool.activityType} />}
          <strong>{tool.name}</strong>
          {tool.preview ? <Tooltip content={`${tool.name} · ${tool.preview}`}><span className="tool-call-preview">{tool.preview}</span></Tooltip> : null}
          <span className="tool-call-state"><Icon size={12} aria-hidden="true" />{tool.label}</span>
          <ChevronDown className="tool-call-chevron" size={14} aria-hidden="true" />
        </summary>
        <div className="tool-call-body">
          {tool.input ? <div className="tool-call-section"><h4>输入</h4><pre>{tool.input}</pre></div> : null}
          {tool.output ? <div className="tool-call-section"><h4>{outputHeading}</h4><pre>{tool.output}</pre></div> : null}
          <details className="tool-call-raw">
            <summary>调试详情<ChevronDown className="tool-call-raw-chevron" size={13} aria-hidden="true" /></summary>
            <pre>{tool.raw}</pre>
          </details>
        </div>
      </details>
    </section>
  )
}
