import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PlatformApi } from '@/api'
import { publishKernelHintBatch } from '@/kernel-hints'
import type { Session } from '@/types'
import { useProjectListSync } from './use-shell-auth-and-data'

afterEach(() => { vi.useRealTimers() })

it('coalesces unknown projects, retries after reconnect, and stops when the account is locked', () => {
  vi.useFakeTimers()
  const api = new PlatformApi()
  const refresh = vi.fn(async () => {})
  const sessions = [{ projectId: 'p' }, { projectId: 'p' }, { projectId: 'q' }] as Session[]
  const { rerender } = renderHook(({ locked }) => {
    useProjectListSync(locked ? null : api, 'owner', [], [...sessions].reverse(), refresh)
  }, { initialProps: { locked: false } })
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  tick(200)
  expect(refresh).toHaveBeenCalledTimes(1)
  rerender({ locked: false })
  tick(1000)
  expect(refresh).toHaveBeenCalledTimes(1)
  act(() => publishKernelHintBatch({ reconnect: true, hints: [] }))
  tick(200)
  expect(refresh).toHaveBeenCalledTimes(2)
  tick(60_000)
  expect(refresh).toHaveBeenCalledTimes(3)
  act(() => publishKernelHintBatch({ reconnect: true, hints: [] }))
  rerender({ locked: true })
  tick(61_000)
  expect(refresh).toHaveBeenCalledTimes(3)
})
