import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LazyBoundary, lazyRetryable } from './lazy-boundary'

describe('LazyBoundary + lazyRetryable', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('re-invokes the dynamic import factory on retry after a real React.lazy rejection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0

    const RecoveredView = ({ title }: { title: string }) => <div>已恢复：{title}</div>
    const FlakyLazy = lazyRetryable(() => {
      calls += 1
      if (calls === 1) {
        return Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/memory.js'))
      }
      return Promise.resolve({ default: RecoveredView })
    })

    render(
      <LazyBoundary fallback={<div>加载中…</div>} label="知识库">
        <FlakyLazy title="工作区草稿保留" />
      </LazyBoundary>,
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('知识库加载失败')).toBeTruthy()
    expect(calls).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: '重新加载模块' }))

    expect(await screen.findByText('已恢复：工作区草稿保留')).toBeTruthy()
    expect(calls).toBe(2)
  })
})
