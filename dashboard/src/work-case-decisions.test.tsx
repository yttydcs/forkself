import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { parseMessageInteraction } from './message-contract'
import { WorkCaseDecisions } from './work-case-decisions'

const initial = parseMessageInteraction({
  id: 'intr_a', subjectId: 'session_a', scope: 'project', projectId: 'project_a', workCaseId: 'case_a',
  title: '先测哪个环境？', summary: '先测哪个环境？', caseStage: 'case_owner', status: 'open',
  createdAt: '2026-12-16T10:00:00Z',
})

it('reconciles a decision without duplicating the title or handoff reason and freezes its duration', async () => {
  const list = vi.fn().mockResolvedValue({ interactions: [initial] })
  const api = { listMessageInteractions: list } as unknown as PlatformApi
  const view = render(<WorkCaseDecisions api={api} projectId="project_a" caseId="case_a" reload={0} />)
  expect(await screen.findByText(/Case 负责人处理中/)).toBeTruthy()
  expect(screen.getAllByText(initial.title)).toHaveLength(1)
  const reason = '当前范围需要确认'
  list.mockResolvedValue({ interactions: [parseMessageInteraction({
    ...initial, status: 'resolved', caseStage: 'human', escalationReason: reason, updatedAt: '2026-12-16T10:08:00Z',
    details: { handoffs: [
      { stage: 'case_owner', at: initial.createdAt },
      { stage: 'human', at: '2026-12-16T10:03:00Z', reason },
    ] },
    resolution: { actorName: '小李', answerText: '在本机测试', resolvedAt: '2026-12-16T10:05:00Z' },
  })] })
  await act(async () => { window.dispatchEvent(new Event('forkself:questions-changed')) })
  expect(screen.getByText(/小李 · 已回答 · 累计 5m/)).toBeTruthy()
  expect(screen.getAllByText(reason)).toHaveLength(1)
  expect(screen.getByText(/本级已用 2m/)).toBeTruthy()
  expect(screen.getByText(/答复 · 在本机测试/)).toBeTruthy()
  view.unmount()
  window.dispatchEvent(new Event('forkself:questions-changed'))
  expect(list).toHaveBeenCalledTimes(2)
  expect(list.mock.calls[1][1].aborted).toBe(true)
})
