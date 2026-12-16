import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { describeTool, isToolItem, summarizeTool, ToolCallCard } from './conversation-tools'
import type { ToolTranscriptItem } from './conversation-tools'
import type { SessionEvent } from './types'

function event(type: string, data: Record<string, unknown>): SessionEvent { return { eventId: type, sessionId: 'session', sequence: 1, type, data, createdAt: '2026-11-28T00:00:00Z' } }
function item(...events: SessionEvent[]): ToolTranscriptItem { return { key: events[0].eventId, role: 'detail', text: '', event: events.at(-1)!, events } }

describe('native tool cards', () => {
  it('preserves ACP status across partial updates rather than marking any tool_result completed', () => {
    const tool = describeTool(item(event('tool_call', { toolCallId: 'acp', title: '读取 README', sessionUpdate: 'tool_call', status: 'in_progress', rawInput: { path: 'README.md' } }), event('tool_result', { toolCallId: 'acp', sessionUpdate: 'tool_call_update', content: [{ type: 'content', content: { type: 'text', text: '部分输出' } }] })), 'running')
    expect(tool.name).toBe('读取 README')
    expect(tool.state).toBe('running')
    expect(tool.output).toBe('部分输出')
    expect(tool.input).toContain('README.md')
  })

  it('reads Pi argument/result fields and an explicit tool failure', () => {
    const tool = describeTool(item(event('tool_call', { toolCallId: 'pi', type: 'tool_execution_start', toolName: 'bash', args: { command: 'npm test' } }), event('tool_result', { toolCallId: 'pi', type: 'tool_execution_end', toolName: 'bash', isError: true, result: { content: [{ type: 'text', text: '1 test failed' }] } })), 'idle')
    expect(tool.name).toBe('bash')
    expect(tool.input).toContain('npm test')
    expect(tool.output).toBe('1 test failed')
    expect(tool.state).toBe('failed')
  })

  it('shows a useful command preview while a structured-argument tool is running', () => {
    const tool = describeTool(item(event('tool_call', { toolCallId: 'pi', type: 'tool_execution_start', toolName: 'bash', args: { command: 'npm test' } })), 'running')
    expect(tool.preview).toBe('npm test')
    expect(tool.state).toBe('running')
  })

  it('reads Codex command fields, output and a nonzero exit code', () => {
    const tool = describeTool(item(event('tool_call', { id: 'command', type: 'commandExecution', command: 'node --version', status: 'inProgress' }), event('tool_result', { id: 'command', type: 'commandExecution', status: 'completed', aggregatedOutput: 'missing executable', exitCode: 1 })), 'idle')
    expect(tool.name).toBe('执行命令')
    expect(tool.input).toBe('node --version')
    expect(tool.output).toBe('missing executable')
    expect(tool.state).toBe('failed')
  })

  it('does not keep a stale running animation after an interrupted native turn', () => {
    const tool = describeTool(item(event('tool_call', { id: 'command', status: 'inProgress' })), 'interrupted')
    expect(tool.state).toBe('unknown')
    expect(tool.label).toBe('状态未确认')
  })

  it('does not promise a pending tool will run after its native turn has ended', () => {
    const entry = item(event('tool_call', { id: 'queued', status: 'pending' }))
    expect(summarizeTool(entry, 'waiting_permission').state).toBe('pending')
    expect(describeTool(entry, 'interrupted').state).toBe('unknown')
    expect(describeTool(entry, 'idle').label).toBe('状态未确认')
  })

  it('identifies native reasoning as an activity rather than inventing a tool', () => {
    const entry = item(event('tool_result', { id: 'thought', type: 'reasoning', status: 'completed', content: [], summary: ['分析接口权限与锁顺序'] }))
    const view = render(<ToolCallCard item={entry} sessionStatus="idle" />)
    const region = screen.getByRole('region', { name: '活动：思考' })
    expect(region).toBeTruthy()
    expect(screen.queryByRole('region', { name: '工具：思考' })).toBeNull()
    expect(region.querySelector('summary.tool-call-heading')).toBeTruthy()
    expect(region.querySelector('.tool-call-preview')?.textContent).toBe('分析接口权限与锁顺序')
    expect(region.textContent).not.toContain('查看详情')
    expect(view.container.querySelector('.tool-call-section h4')?.textContent).toBe('思考内容')
  })

  it.each([
    { type: 'reasoning', expectedName: '活动：思考' },
    { type: 'plan', expectedName: '活动：制定计划' },
    { type: 'contextCompaction', expectedName: '活动：压缩上下文' },
  ])('keeps $type out of tool grouping with localized name and non-question icon', ({ type, expectedName }) => {
    const entry = item(event('tool_result', { id: 'activity', type, status: 'completed' }))
    expect(isToolItem(entry)).toBe(false)
    expect(summarizeTool(entry, 'idle').isTool).toBe(describeTool(entry, 'idle').isTool)
    const view = render(<ToolCallCard item={entry} sessionStatus="idle" />)
    expect(screen.getByRole('region', { name: expectedName })).toBeTruthy()
    expect(view.container.querySelector('.lucide-circle-help')).toBeNull()
  })

  it('does not let later undefined data fields overwrite earlier tool metadata', () => {
    const entry = item(
      event('tool_call', { toolCallId: 't1', title: '运行单测', rawInput: { command: 'vitest' } }),
      event('tool_result', { toolCallId: 't1', title: undefined, rawInput: undefined, status: 'completed', rawOutput: 'passed' }),
    )
    const tool = describeTool(entry, 'idle')
    expect(tool.name).toBe('运行单测')
    expect(tool.input).toContain('vitest')
    expect(tool.output).toBe('passed')
  })

  it('keeps hostile and unknown fields as inspectable text under 调试详情', () => {
    const hostile = '<img src=x onerror=alert(1)>'
    const entry = item(event('tool_result', { title: hostile, rawOutput: hostile, unknown: { opaque: 'retained' }, status: 'completed' }))
    const view = render(<ToolCallCard item={entry} sessionStatus="idle" />)
    expect(screen.getByRole('region', { name: `工具：${hostile}` })).toBeTruthy()
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.textContent).toContain(hostile)
    expect(view.container.querySelector('.tool-call-raw summary')?.textContent).toBe('调试详情')
    expect(view.container.querySelector('.tool-call-raw pre')?.textContent).toContain('retained')
  })

  it('pairs truncated tool results cleanly and surfaces truncated details without losing status', () => {
    const entry = item(
      event('tool_call', { toolCallId: 'call_1/1', type: 'tool_execution_start', toolName: 'mcp__ai_builder_memory__memory_read', args: { ids: ['mem_1'] } }),
      event('tool_result', { toolCallId: 'call_1/1', type: 'tool_execution_end', toolName: 'mcp__ai_builder_memory__memory_read', isError: false, truncated: true, details: '{"items":[...truncated' }),
    )
    const tool = describeTool(entry, 'running')
    expect(tool.state).toBe('completed')
    expect(tool.preview).toBe('输出较大已截断')
    expect(tool.output).toContain('truncated')
  })
})
