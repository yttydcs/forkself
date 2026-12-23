import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { transcript } from './conversation'
import { useIncrementalTranscript } from './incremental-transcript'
import type { SessionEvent } from './types'

function event(sequence: number, type: string, text?: string, data?: SessionEvent['data']): SessionEvent {
  return { eventId: String(sequence), sequence, sessionId: 'session', type, text, data, createdAt: '' }
}

type Props = { events: SessionEvent[]; error?: string; startup?: string | null }

function setup(events: SessionEvent[]) {
  const build = vi.fn(transcript)
  const view = renderHook(({ events, error, startup }: Props) => useIncrementalTranscript(build, events, error, startup), {
    initialProps: { events },
  })
  function update(props: Props, expectRebuild: boolean) {
    build.mockClear()
    view.rerender(props)
    expect(view.result.current).toEqual(transcript(props.events, props.error, props.startup))
    expect(build).toHaveBeenCalledTimes(expectRebuild ? 1 : 0)
    return view.result.current
  }
  return { update, initial: view.result.current }
}

describe('incremental conversation transcript', () => {
  const history = [
    event(1, 'user_message', '请求'),
    event(2, 'assistant_message', '上一轮'),
    event(3, 'user_message', '继续'),
    event(4, 'assistant_delta', '第'),
  ]

  it('reuses immutable history while extending one streamed reply in contiguous batches', () => {
    const { initial, update } = setup(history)
    const batch = [...history, event(5, 'assistant_delta', '一'), event(6, 'assistant_delta', '条')]
    const items = update({ events: batch }, false)
    expect(items[1]).toBe(initial[1])
    expect(items.at(-1)).not.toBe(initial.at(-1))
    expect(initial.at(-1)).toMatchObject({ text: '第', endSequence: 4 })
    const final = [...batch, event(7, 'assistant_delta', '回复'), event(8, 'assistant_delta')]
    update({ events: final }, false)
    expect(items.at(-1)).toMatchObject({ text: '第一条', endSequence: 6 })
    update({ events: [...final, event(9, 'assistant_message', '第一条回复')] }, true)
  })

  it('keeps explicit turn identity across both field spellings and rebuilds at a new turn', () => {
    const prior = [...history, event(5, 'assistant_delta', '片段', { turnId: 'a' })]
    const { update } = setup(prior)
    const batch = [...prior, event(6, 'assistant_delta', '一', { turn_id: 'a' })]
    update({ events: batch }, false)
    update({ events: [...batch, event(7, 'assistant_delta', '二'), event(8, 'assistant_delta', '新', { turnId: 'b' })] }, true)
  })

  it('detects repaired history even when the first and last objects of the prefix match', () => {
    const { update } = setup(history)
    const events = history.slice()
    events[1] = event(2, 'assistant_message', '校正后的回复')
    events.push(event(5, 'assistant_delta', '一'))
    update({ events }, true)
    update({ events: history }, true)
  })

  it('rebuilds for replay boundaries even if a batch starts and ends with deltas', () => {
    const prior = [event(1, 'native_session'), event(2, 'status', '', { status: 'idle' }), event(3, 'assistant_delta', '重播')]
    const { update } = setup(prior)
    const events = [...prior, event(4, 'assistant_delta', '内容'), event(5, 'native_session'), event(6, 'assistant_delta', '恢复')]
    const items = update({ events }, true)
    expect(items.map(item => item.text)).toEqual(['恢复'])
  })

  it('falls back for actions, mixed sessions or non-monotonic sequences', () => {
    for (const boundary of [
      event(5, 'tool_call', '读取'),
      event(5, 'file_delivery_link', '', { sourceEventId: '4', assetId: 'image' }),
      { ...event(5, 'assistant_delta', '其他'), sessionId: 'other' },
      event(4, 'assistant_delta', '重复'),
    ]) {
      const { update } = setup(history)
      update({ events: [...history, boundary, event(6, 'assistant_delta', '继续')] }, true)
    }
  })

  it('does not reuse results across session or startup diagnostics', () => {
    const { update } = setup(history)
    const events = [...history, event(5, 'assistant_delta', '一')]
    update({ events, error: '会话失败' }, true)
    update({ events: [...events, event(6, 'assistant_delta', '二')] }, true)
    update({ events: [...events, event(6, 'assistant_delta', '三')], startup: '启动失败' }, true)
  })
})
