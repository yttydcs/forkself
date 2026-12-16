import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CaseWarRoom } from './case-detail-modal'
import { parseCaseDetailResponse } from './kernel-contract'
import type { Case, CaseDetailResponse } from './types'

describe('Case overview metrics and granular node interventions', () => {
  it('displays tree duration/token telemetry and triggers per-node retry, cancel, and batch retry', async () => {
    const root: Case = {
      id: 'case_root',
      title: 'Pulse v2 架构重构',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'waiting_human',
      nodeId: 'integrated',
      attempt: 1,
      queueReason: 'child_failed',
      lastSeq: 8,
      updatedAt: '2026-12-14T11:00:00Z',
      childCount: 2,
    }
    const childFailed: Case = {
      id: 'case_m1',
      parentCaseId: 'case_root',
      title: '后端 API 分层',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'failed',
      nodeId: 'implement',
      attempt: 3,
      queueReason: '',
      lastSeq: 6,
      updatedAt: '2026-12-14T10:55:00Z',
    }
    const childRunning: Case = {
      id: 'case_m2',
      parentCaseId: 'case_root',
      title: '前端 ES Modules 拆分',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'running',
      nodeId: 'implement',
      attempt: 1,
      queueReason: '',
      lastSeq: 4,
      updatedAt: '2026-12-14T10:59:00Z',
    }

    const detail: CaseDetailResponse = {
      case: root,
      protocolId: 'software-milestone/v1',
      protocolHash: 'h1',
      configVersion: 1,
      children: [childFailed, childRunning],
      dependsOn: [],
      metrics: {
        self: {
          caseId: 'case_root',
          durationMs: 255_000,
          active: true,
          attempt: 1,
          loops: 1,
          maxLoops: 3,
          sessionCount: 0,
          inputTokens: 0,
          cachedTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        },
        tree: {
          caseId: 'case_root',
          durationMs: 255_000,
          active: true,
          attempt: 1,
          loops: 1,
          maxLoops: 3,
          sessionCount: 3,
          inputTokens: 32_000,
          cachedTokens: 8_000,
          outputTokens: 10_500,
          totalTokens: 42_500,
        },
        byCase: {
          case_m1: {
            caseId: 'case_m1',
            durationMs: 132_000,
            active: false,
            attempt: 3,
            loops: 2,
            maxLoops: 3,
            sessionCount: 2,
            inputTokens: 20_000,
            cachedTokens: 5_000,
            outputTokens: 6_000,
            totalTokens: 26_000,
          },
          case_m2: {
            caseId: 'case_m2',
            durationMs: 65_000,
            active: true,
            attempt: 1,
            loops: 0,
            maxLoops: 3,
            sessionCount: 1,
            inputTokens: 12_000,
            cachedTokens: 3_000,
            outputTokens: 4_500,
            totalTokens: 16_500,
          },
        },
      },
    }

    const onRetry = vi.fn().mockResolvedValue({ case: childFailed })
    const onCancel = vi.fn().mockResolvedValue({ case: childRunning })

    render(
      <CaseWarRoom
        caseId="case_root"
        initialCase={root}
        cases={[root, childFailed, childRunning]}
        sessions={[]}
        onOpenCase={vi.fn()}
        onLoadDetail={vi.fn().mockResolvedValue(parseCaseDetailResponse(detail))}
        onLoadEvents={vi.fn().mockResolvedValue({ items: [], nextAfterSeq: 0 })}
        onRetry={onRetry}
        onCancel={onCancel}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('耗时 4m 15s')).toBeTruthy()
      expect(screen.getByText('42.5K tok')).toBeTruthy()
      expect(screen.getByText('重试 1/3')).toBeTruthy()
    })

    // Per-node DAG telemetry
    expect(screen.getByText('2m 12s')).toBeTruthy()
    expect(screen.getByText('26.0K tok')).toBeTruthy()
    expect(screen.getByText('重试 2/3')).toBeTruthy()

    // Inline retry on failed milestone card
    fireEvent.click(screen.getByRole('button', { name: '重试 后端 API 分层' }))
    await waitFor(() => {
      expect(onRetry).toHaveBeenCalledWith('case_m1', '人工发起单节点重试')
    })

    // Inline stop on running milestone card
    fireEvent.click(screen.getByRole('button', { name: '中止 前端 ES Modules 拆分' }))
    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledWith('case_m2', '人工中止该里程碑')
    })

    // Batch retry failed children button
    fireEvent.click(screen.getByRole('button', { name: '重试失败子项 (1)' }))
    await waitFor(() => {
      expect(onRetry).toHaveBeenCalledWith('case_m1', '人工批量重试失败子事项')
    })
  })
})
