import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { type BoardDetail, parseBoardDetail } from './case-board-contract'
import type { Session } from './types'
import { WorkCaseMap } from './work-case-map'

const now = '2026-12-16T00:00:00Z'
const session: Session = {
  id: 'agent', title: '界面开发', projectId: 'project', machineId: 'm', harnessId: 'codex', cwd: '/work',
  status: 'idle', createdAt: now, updatedAt: now,
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
}
const draft = { id: 'a', title: '设计首页', version: 1, state: 'open' }
const build = { ...draft, id: 'b', title: '开发首页', state: 'working', assigneeSessionId: session.id, dependsOn: ['a'] }
const review = { ...draft, id: 'c', title: '检查首页', state: 'in_review', dependsOn: ['a', 'b'] }
const sourceReview: BoardDetail['reviews'][number] = {
  id: 'r1', taskId: draft.id, submissionId: 'sub1', key: 'design_review', status: 'changes_requested',
  assignedSessionId: 'reviewer', originalSessionId: 'reviewer', assignmentRev: 1, summary: '需要调整布局',
}
const finding = { ...draft, id: 'f1', title: '修复布局', originReviewId: sourceReview.id }

type TestTask = typeof draft & { dependsOn?: string[]; assigneeSessionId?: string; originReviewId?: string; currentSubmissionId?: string }

function setup(tasks: TestTask[], history: Partial<Pick<BoardDetail, 'reviews' | 'submissions'>> = {}) {
  const detail = parseBoardDetail({
    case: { id: 'case', title: '项目首页', projectId: 'project', creatorId: 'user', objective: '优化首页', version: 1,
      status: 'active', priority: 'P2', taskCount: tasks.length, doneCount: tasks.filter(t => t.state === 'done').length,
      running: 0, queued: 0, maxSessions: 0, updatedAt: now },
    tasks, ...history,
  })
  const onOpenSession = vi.fn()
  render(<WorkCaseMap detail={detail} initialView="board" timeline={<div />} sessions={new Map([[session.id, session]])}
    onOpenSession={onOpenSession} onOpenTask={vi.fn()} />)
  return onOpenSession
}

const showGraph = () => fireEvent.click(screen.getByRole('button', { name: '依赖图' }))
const column = (name: string) => within(screen.getByRole('region', { name }))

describe('WorkCaseMap', () => {
  it('groups work by state and keeps canceled tasks out of the completion count', () => {
    const onOpen = setup([draft, build, review,
      { ...draft, id: 'd', state: 'changes_requested', title: '调整布局' },
      { ...draft, id: 'e', state: 'done', title: '确认范围' },
      { ...draft, id: 'f', state: 'canceled', title: '废弃方案' },
    ])
    expect(column('待处理').getByText(draft.title)).toBeTruthy()
    expect(column('待处理').getByRole('article', { name: '调整布局' }).textContent).toContain('需修改')
    expect(column('执行中').getByText(build.title)).toBeTruthy()
    expect(column('复查中').getByText(review.title)).toBeTruthy()
    expect(column('已完成').getAllByRole('article')).toHaveLength(1)
    expect(column('已完成').getByText('确认范围')).toBeTruthy()
    fireEvent.click(screen.getByText('已取消'))
    expect(screen.getByText('废弃方案')).toBeTruthy()
    fireEvent.click(column('执行中').getByRole('button', { name: '打开执行会话 界面开发' }))
    expect(onOpen).toHaveBeenCalledWith(session.id)
  })

  it('draws only declared dependencies, including shortcuts, and preserves independent tasks', () => {
    const onOpen = setup([review, { ...build, dependsOn: ['a', 'a'] }, draft, { ...draft, id: 'd', title: '整理文档' }])
    showGraph()
    const graph = screen.getByRole('region', { name: '任务依赖图' })
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(3)
    expect(within(graph).getAllByRole('article').map(card => card.getAttribute('aria-label')))
      .toEqual([draft.title, build.title, review.title])
    expect(within(graph).getByText('前置任务为设计首页、开发首页')).toBeTruthy()
    expect(column('独立任务').getByText('整理文档')).toBeTruthy()
    fireEvent.click(within(graph).getByRole('button', { name: '打开执行会话 界面开发' }))
    expect(onOpen).toHaveBeenCalledWith(session.id)
    fireEvent.click(screen.getByRole('button', { name: '看板' }))
    expect(column('复查中').getByText(review.title)).toBeTruthy()
  })

  it('links all four review findings to the reviewed task and leaves unrelated work in the same session independent', () => {
    const findings = ['修复布局', '调整对比度', '补充空态', '修正间距'].map((title, index) => ({
      ...finding, id: `f${index + 1}`, title,
    }))
    setup([...findings, { ...draft, assigneeSessionId: session.id },
      { ...draft, id: 'd', title: '整理文档', assigneeSessionId: session.id },
      { ...draft, id: 'e', title: '更新日志', assigneeSessionId: session.id },
    ], { reviews: [sourceReview] })
    showGraph()
    const graph = screen.getByRole('region', { name: '任务依赖图' })
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(4)
    expect(graph.querySelectorAll('path[data-relation="review"]')).toHaveLength(4)
    expect(within(graph).getAllByRole('article').map(card => card.getAttribute('aria-label')))
      .toEqual([draft.title, ...findings.map(task => task.title)])
    expect(within(graph).queryByText(/前置任务为/)).toBeNull()
    expect(column('独立任务').getAllByRole('article').map(card => card.getAttribute('aria-label')))
      .toEqual(['整理文档', '更新日志'])
  })

  it('draws a single dependency when a finding explicitly depends on its reviewed task', () => {
    setup([draft, { ...finding, dependsOn: [draft.id] }], { reviews: [sourceReview] })
    showGraph()
    const graph = screen.getByRole('region', { name: '任务依赖图' })
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(1)
    expect(graph.querySelectorAll('path[data-relation="dependency"]')).toHaveLength(1)
    expect(within(graph).getByText('前置任务为设计首页')).toBeTruthy()
  })

  it('keeps the original review direction when a later submission resolves the finding', () => {
    const original = { id: sourceReview.submissionId, taskId: draft.id, revision: 1, artifactRef: 'v1',
      summary: '首页初稿', submittedBy: session.id, resolves: [] }
    const fix = { ...original, id: 'sub2', revision: 2, artifactRef: 'v2', summary: '修复布局', resolves: [finding.id] }
    setup([{ ...finding, state: 'done' }, { ...draft, currentSubmissionId: fix.id, state: 'in_review' }],
      { reviews: [sourceReview], submissions: [original, fix] })
    showGraph()
    const graph = screen.getByRole('region', { name: '任务依赖图' })
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(1)
    expect(graph.querySelectorAll('path[data-relation="review"]')).toHaveLength(1)
    expect(within(graph).getAllByRole('article').map(card => card.getAttribute('aria-label')))
      .toEqual([draft.title, finding.title])
    expect(screen.queryByText(/存在循环依赖/)).toBeNull()
  })

  it('retains findings without guessing edges when the review or its task is missing', () => {
    setup([draft, { ...finding, id: 'f2', title: '缺少复查', originReviewId: draft.id }, finding],
      { reviews: [{ ...sourceReview, taskId: 'missing' }] })
    showGraph()
    expect(screen.getAllByRole('article').map(card => card.getAttribute('aria-label')).sort())
      .toEqual([draft.title, '缺少复查', finding.title].sort())
    expect(screen.getByRole('region', { name: '任务视图' }).querySelectorAll('path[marker-end]')).toHaveLength(0)
  })

  it('shows parallel tasks without inventing ordering or session links', () => {
    setup([draft, { ...build, dependsOn: [], assigneeSessionId: 'missing' }])
    showGraph()
    expect(column('独立任务').getAllByRole('article')).toHaveLength(2)
    expect(column('独立任务').getByText('会话不可用')).toBeTruthy()
    expect(column('独立任务').queryByRole('button', { name: /打开执行会话/ })).toBeNull()
    expect(screen.queryByRole('region', { name: '任务依赖图' })).toBeNull()
  })

  it('retains cyclic, self-referencing and downstream tasks, and identifies missing dependencies', () => {
    setup([{ ...draft, dependsOn: ['b'] }, build, { ...review, dependsOn: ['b', 'missing'] },
      { ...draft, id: 'd', title: '自引用', dependsOn: ['d'] }])
    showGraph()
    expect(screen.getByText(/存在循环依赖/)).toBeTruthy()
    expect(screen.getByText(/「检查首页」缺少前置任务/)).toBeTruthy()
    const graph = screen.getByRole('region', { name: '任务依赖图' })
    expect(within(graph).getAllByRole('article')).toHaveLength(4)
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(4)
  })

  it('shows an empty state before the first task is created', () => {
    setup([])
    expect(screen.getByText('尚未拆分任务。')).toBeTruthy()
    showGraph()
    expect(screen.getByText('尚未拆分任务。')).toBeTruthy()
  })

  it('reports duplicate task identities instead of overwriting a card', () => {
    setup([draft, { ...draft, title: '重名记录' }])
    expect(screen.getByText(/任务记录重复/)).toBeTruthy()
  })
})
