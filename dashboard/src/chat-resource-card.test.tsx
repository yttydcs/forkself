import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  ChatResourceCardGroup,
  extractResourceLinks,
  mergeResourceActivity,
  parseResourceUri,
  parseResourceActivityData,
} from './chat-resource-card'
import { Conversation, groupTranscript, transcript } from './conversation'
import { MessageMarkdown } from './message-markdown'
import { parseScriptRun, parseScriptSummary } from './script-contract'
import { ScriptMilestoneTrack } from './script-milestone-track'
import type { Session, SessionEvent } from './types'
import { openResource, createWorkspaceState, findTableView, findMemoryView } from './workspace-state'

function makeEvent(overrides: Partial<SessionEvent> & Pick<SessionEvent, 'eventId' | 'sequence' | 'type'>): SessionEvent {
  return {
    sessionId: 'sess_1',
    createdAt: '2026-12-06T00:00:00Z',
    ...overrides,
  }
}

const sampleSession: Session = {
  id: 'sess_1',
  machineId: 'mach_1',
  harnessId: 'codex',
  cwd: '/workspace',
  title: '测试会话',
  status: 'idle',
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: false, steer: false, inspect: false },
  createdAt: '2026-12-06T00:00:00Z',
  updatedAt: '2026-12-06T00:00:00Z',
}

describe('chat resource activity contract & aggregation', () => {
  it('merges same-turn table create + column + append writes into one evolved card', () => {
    const events: SessionEvent[] = [
      makeEvent({ eventId: 'e1', sequence: 1, type: 'user_message', text: '建表并写入' }),
      makeEvent({
        eventId: 'e2',
        sequence: 2,
        type: 'resource_activity',
        data: {
          resourceKind: 'table',
          action: 'created',
          resourceId: 'tbl_1',
          title: 'Q4 线索表',
          meta: { columnCount: 3, rowCount: 0 },
        },
      }),
      makeEvent({
        eventId: 'e3',
        sequence: 3,
        type: 'resource_activity',
        data: {
          resourceKind: 'table',
          action: 'updated',
          resourceId: 'tbl_1',
          title: 'Q4 线索表',
          meta: { columnCount: 5, deltaCols: 2 },
        },
      }),
      makeEvent({
        eventId: 'e4',
        sequence: 4,
        type: 'resource_activity',
        data: {
          resourceKind: 'table',
          action: 'written',
          resourceId: 'tbl_1',
          title: 'Q4 线索表',
          meta: { rowCount: 48, deltaRows: 48 },
        },
      }),
      makeEvent({ eventId: 'e5', sequence: 5, type: 'assistant_message', text: '已建表并写入 48 行。' }),
    ]

    const grouped = groupTranscript(transcript(events))
    const resourceGroups = grouped.filter((item) => item.role === 'resource-group')
    expect(resourceGroups).toHaveLength(1)
    if (resourceGroups[0].role === 'resource-group') {
      expect(resourceGroups[0].items).toHaveLength(1)
      expect(resourceGroups[0].items[0].activity.action).toBe('created')
      expect(resourceGroups[0].items[0].activity.meta?.columnCount).toBe(5)
      expect(resourceGroups[0].items[0].activity.meta?.rowCount).toBe(48)
    }
    // Placed cleanly after the assistant message
    const assistantIdx = grouped.findIndex((item) => item.role === 'assistant')
    const resourceIdx = grouped.findIndex((item) => item.role === 'resource-group')
    expect(resourceIdx).toBe(assistantIdx + 1)
  })

  it('resolves create followed by delete into deleted state', () => {
    const first = parseResourceActivityData({
      resourceKind: 'file',
      action: 'uploaded',
      resourceId: 'asset_1',
      title: 'temp.csv',
    })!
    const second = parseResourceActivityData({
      resourceKind: 'file',
      action: 'deleted',
      resourceId: 'asset_1',
      title: 'temp.csv',
    })!
    const merged = mergeResourceActivity(first, second)
    expect(merged.action).toBe('deleted')
  })

  it('deduplicates current and legacy resource links while ignoring code and unknown protocols', () => {
    const md = [
      '找到 [客户表](forkself://table/tbl_123) 和 [部署记忆](aib://memory/mem_456)。',
      '```markdown',
      '[示例](forkself://table/tbl_codeblock)',
      '```',
      '重复链接 [客户表](aib://table/tbl_123) 与非法 [坏链](forkself://evil/1) 和 [伪装](notforkself://table/tbl_other)。',
    ].join('\n')
    const found = extractResourceLinks(md)
    expect(found.map((item) => `${item.resourceKind}:${item.resourceId}`)).toEqual([
      'table:tbl_123',
      'memory:mem_456',
    ])
    expect(parseResourceUri('aib://table/tbl_123')).toEqual({ kind: 'table', id: 'tbl_123' })
    expect(parseResourceUri('aib://table/../bad')).toBeNull()
    expect(parseResourceUri('aib://file/%2e')).toBeNull()
    expect(parseResourceUri('aib://file/unsafe%2fid')).toBeNull()
    expect(parseResourceUri('forkself://file/unsafe%2fid')).toBeNull()
    expect(parseResourceUri('forkself://file/%2e%2e')).toBeNull()
    expect(parseResourceUri('forkself://table/../bad')).toBeNull()
    expect(parseResourceUri('javascript://table/tbl_123')).toBeNull()
    expect(parseResourceActivityData({ resourceKind: 'file', resourceId: '..', action: 'uploaded' })).toBeNull()
  })
})

describe('script milestones contract & dot-track UI', () => {
  it('parses script milestones and run progress', () => {
    const summary = parseScriptSummary({
      id: 'scr_1',
      scope: 'project',
      projectId: 'proj_1',
      name: 'health-check',
      runtime: 'python',
      execMode: 'inline',
      concurrencyPolicy: 'queue',
      timeoutSeconds: 300,
      cronEnabled: false,
      milestones: [
        { id: 'fetch', label: '拉取线索' },
        { id: 'dedup', label: '去重校验' },
      ],
    })
    expect(summary.milestones).toEqual([
      { id: 'fetch', label: '拉取线索' },
      { id: 'dedup', label: '去重校验' },
    ])

    const run = parseScriptRun({
      id: 'srun_1',
      scriptId: 'scr_1',
      status: 'running',
      progress: {
        percent: 45,
        currentStep: 'dedup',
        milestones: [
          { id: 'fetch', label: '拉取线索', status: 'done', durationMs: 250 },
          { id: 'dedup', label: '去重校验', status: 'running', percent: 50, detail: '24/48' },
        ],
      },
    })
    expect(run.progress?.milestones).toHaveLength(2)
    expect(run.progress?.milestones[1].detail).toBe('24/48')
  })

  it('renders milestone dot nodes with accessible labels and hover tooltips', () => {
    render(
      <ScriptMilestoneTrack
        runStatus="running"
        progress={{
          percent: 50,
          milestones: [
            { id: 'fetch', label: '拉取线索', status: 'done', durationMs: 300 },
            { id: 'dedup', label: '去重校验', status: 'running', detail: '24/48' },
            { id: 'grade', label: '客户分级', status: 'pending' },
          ],
        }}
      />,
    )
    expect(screen.getByRole('button', { name: /1\/3 拉取线索（已完成 · 300ms）/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /2\/3 去重校验（进行中 · 24\/48）/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /3\/3 客户分级（等待执行）/ })).toBeTruthy()
  })
})

describe('ChatResourceCardGroup & MessageMarkdown integration', () => {
  it('opens supported file cards as previews and loads thumbnails only for confirmed raster images', () => {
    const onPreviewFile = vi.fn()
    const onOpenResource = vi.fn()
    const resolveAssetUrl = vi.fn((assetId: string) => '/assets/' + assetId)
    const file = { resourceKind: 'file', action: 'uploaded' } as const
    const meta = { mediaType: 'text/plain', size: 120, previewable: false }
    const view = render(
      <ChatResourceCardGroup
        variant="activity"
        items={[
          { ...file, resourceId: 'code', title: 'script.py', meta },
          { ...file, resourceId: 'pdf', title: 'report.pdf', meta: { ...meta, mediaType: 'application/pdf' } },
          { ...file, resourceId: 'png', title: 'plot.png', meta: { ...meta, mediaType: 'image/png', previewable: true } },
          { ...file, resourceId: 'svg', title: 'icon.svg', meta: { ...meta, mediaType: 'image/svg+xml', previewable: true } },
          { ...file, resourceId: 'found', title: '资料', action: 'found' },
        ]}
        callbacks={{ onPreviewFile, onOpenResource, resolveAssetUrl }}
      />,
    )
    expect(resolveAssetUrl).toHaveBeenCalledExactlyOnceWith('png', true)
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/assets/png')
    fireEvent.click(screen.getByRole('button', { name: 'script.py：预览文件' }))
    fireEvent.click(screen.getByText('report.pdf'))
    fireEvent.click(screen.getByRole('button', { name: 'plot.png：预览图片' }))
    expect(onPreviewFile.mock.calls.map(([file]) => file.assetId)).toEqual(['code', 'pdf', 'png'])
    expect(onPreviewFile.mock.calls[0][0]).toEqual({ ...meta, assetId: 'code', name: 'script.py' })
    fireEvent.click(screen.getByRole('button', { name: 'icon.svg：预览文件' }))
    expect(onPreviewFile.mock.calls.at(-1)?.[0].assetId).toBe('svg')
    fireEvent.click(screen.getByRole('button', { name: '资料：查看文件' }))
    expect(onOpenResource.mock.calls.map(([item]) => item.resourceId)).toEqual(['found'])
  })

  it('does not request thumbnails or allow preview actions on read-only and deleted cards', () => {
    const item = {
      resourceKind: 'file', action: 'uploaded', resourceId: 'asset_1', title: 'plot.png',
      meta: { mediaType: 'image/png', previewable: true, size: 1 },
    } as const
    const callbacks = { onPreviewFile: vi.fn(), resolveAssetUrl: vi.fn() }
    const view = render(<ChatResourceCardGroup variant="activity" items={[item]} callbacks={{ ...callbacks, readOnly: true }} />)
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(<ChatResourceCardGroup variant="activity" items={[{ ...item, action: 'deleted' }]} callbacks={callbacks} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(callbacks.resolveAssetUrl).not.toHaveBeenCalled()
  })

  it('previews a platform file in the conversation split using only its asset URL', () => {
    const events = [makeEvent({
      eventId: 'upload', sequence: 1, type: 'resource_activity',
      data: {
        resourceKind: 'file', action: 'uploaded', resourceId: 'asset_1', title: 'example.webm',
        meta: { mediaType: 'video/webm', size: 2048, previewable: false },
      },
    })]
    const onOpenResource = vi.fn()
    const onOpenAttachment = vi.fn()
    render(
      <Conversation
        apiOrigin="https://controller.example"
        session={sampleSession}
        events={events}
        eventError={null}
        busy={false}
        onAction={async () => true}
        onMachine={() => {}}
        onOpenResource={onOpenResource}
        onOpenAttachment={onOpenAttachment}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'example.webm：预览文件' }))
    const pane = screen.getByRole('region', { name: 'example.webm' })
    const url = 'https://controller.example/api/v1/assets/asset_1/content'
    expect(pane.querySelector('video')?.getAttribute('src')).toBe(url + '?preview=1')
    expect(pane.querySelector('a[download]')?.getAttribute('href')).toBe(url)
    expect(onOpenResource).not.toHaveBeenCalled()
    expect(onOpenAttachment).not.toHaveBeenCalled()
  })

  it('renders deleted resources as non-clickable strikethrough and hides open/cite actions', () => {
    const onOpen = vi.fn()
    const onCite = vi.fn()
    render(
      <ChatResourceCardGroup
        variant="activity"
        items={[
          { resourceKind: 'memory', action: 'updated', resourceId: 'mem_1', title: '清洗规则', meta: { prevVersion: 1, version: 2 } },
          { resourceKind: 'table', action: 'deleted', resourceId: 'tbl_old', title: '临时草稿表', meta: { columnCount: 3, rowCount: 12 } },
        ]}
        callbacks={{ onOpenResource: onOpen, onCiteResource: onCite }}
      />,
    )
    expect(screen.getByText('v1 → v2')).toBeTruthy()
    expect(screen.getByText('已删除')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /临时草稿表/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '清洗规则：在右侧分屏查看记忆' }))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 'mem_1' }))
    fireEvent.click(screen.getByRole('button', { name: '引用 清洗规则 到输入框' }))
    expect(onCite).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 'mem_1' }))
  })

  it('keeps invalid resource links and lookalike schemes non-interactive', () => {
    const { container } = render(
      <MessageMarkdown
        text="[伪装](notforkself://table/tbl_9) [未知](forkself://evil/id) [非法文件](forkself://file/unsafe%2Fid)"
        onOpenResource={vi.fn()}
      />,
    )
    expect(container.querySelector('button, a, img')).toBeNull()
  })

  it('renders current and legacy resource links in assistant markdown as clickable chips and found-resource cards', async () => {
    const onOpenResource = vi.fn()
    render(
      <MessageMarkdown
        text="已定位到 [客户线索表](forkself://table/tbl_9) 与 [部署说明](aib://memory/mem_9)。"
        onOpenResource={onOpenResource}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '客户线索表' }))
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({
      resourceKind: 'table',
      resourceId: 'tbl_9',
      action: 'found',
    }))

    fireEvent.click(screen.getByRole('button', { name: '部署说明' }))
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({ resourceKind: 'memory', resourceId: 'mem_9' }))

    const events: SessionEvent[] = [
      makeEvent({ eventId: 'u1', sequence: 1, type: 'user_message', text: '帮我找线索表' }),
      makeEvent({ eventId: 'a1', sequence: 2, type: 'assistant_message', text: '在这里：[客户线索表](forkself://table/tbl_9)' }),
    ]
    render(
      <Conversation
        session={sampleSession}
        events={events}
        eventError={null}
        busy={false}
        onAction={async () => true}
        onMachine={() => {}}
        onOpenResource={onOpenResource}
      />,
    )
    await waitFor(() => {
      expect(screen.getByLabelText('找到的资源：客户线索表')).toBeTruthy()
    })
    // Artifacts summary button appears in header
    expect(screen.getByRole('button', { name: /产出物/ })).toBeTruthy()
  })

  it('supports opening table and memory split panes in workspace state', () => {
    let ws = createWorkspaceState()
    ws = openResource(ws, { kind: 'table', tableId: 'tbl_1', title: '线索表' }, 'right')
    ws = openResource(ws, { kind: 'memory', memoryId: 'mem_1', title: '规则' }, 'right')
    expect(findTableView(ws, 'tbl_1')).not.toBeNull()
    expect(findMemoryView(ws, 'mem_1')).not.toBeNull()
  })
})
