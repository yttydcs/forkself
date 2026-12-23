import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseBoardDetail } from './case-board-contract'
import { caseHistory } from './case-history'
import { CaseTasks } from './case-tasks'
import type { Session } from './types'

const at = (hour: number) => `2026-12-09T0${hour}:00:00Z`
const worker: Session = {
  id: 'worker', title: '青禾', projectId: 'p', machineId: 'm', harnessId: 'h', cwd: '/work',
  status: 'running', createdAt: at(1), updatedAt: at(8),
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
}
const item = { id: 'c', projectId: 'p', creatorId: 'user', title: '冬季更新', objective: '下雪时仍能看清灯塔。',
  priority: 'P2', maxSessions: 3, version: 1, status: 'succeeded', running: 0, queued: 0, updatedAt: at(8),
  ownerSessionId: 'worker', taskCount: 4, doneCount: 3 }
const main = { id: 'main', title: '灯塔导航', assigneeSessionId: worker.id, version: 3, state: 'done', currentSubmissionId: 's2',
  reviewers: [{ key: 'functional_test', sessionId: 'reviewer' }] }
const fix = { id: 'fix', title: '提高可见度', state: 'done', originReviewId: 'feedback', assigneeSessionId: 'worker',
  createdAt: at(3), updatedAt: at(7), version: 1 }
const other = { ...fix, id: 'other', title: '修复边缘锯齿', originReviewId: 'audit', currentSubmissionId: 's3' }
const canceled = { id: 'canceled', title: '废弃方案', version: 1, state: 'canceled' }
const first = { id: 's1', taskId: 'main', revision: 1, artifactRef: 'ref-1', summary: '旧版航标', submittedBy: worker.id, createdAt: at(2) }
const second = { ...first, id: 's2', revision: 2, artifactRef: 'ref-2', summary: '已提高亮度并消除锯齿', createdAt: at(6), resolves: ['fix', 'other'] }
const third = { ...first, id: 's3', taskId: 'other', createdAt: at(4) }
const feedback = { id: 'feedback', key: 'functional_test', taskId: 'main', submissionId: 's1', status: 'changes_requested',
  assignedSessionId: 'reviewer', originalSessionId: 'reviewer', assignmentRev: 1, summary: '光束太暗', updatedAt: at(3) }
const audit = { ...feedback, id: 'audit', key: 'code_review', summary: '边缘处理不完整' }
const success = { ...feedback, id: 'pass', submissionId: 's2', status: 'approved', summary: '已复测' }
const data = { case: item, tasks: [other, canceled, main, fix], submissions: [second, first, third], reviews: [feedback, audit, success] }

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

function setup(input: unknown, canEdit = false, session = worker) {
  const toggle = vi.fn()
  const openSession = vi.fn()
  const edit = vi.fn()
  render(<CaseTasks detail={parseBoardDetail(input)} sessions={new Map([[worker.id, session]])} canEdit={canEdit}
    openSession={openSession} edit={edit} refresh={vi.fn()} toggle={toggle} showTitle decisions={<span>决策内容</span>} />)
  return { toggle, openSession, edit }
}

describe('CaseTasks', () => {
  it('shows main progress independently of repairs and canceled tasks and routes the live controls', () => {
    const { toggle, openSession, edit } = setup({ case: { ...item, status: 'active', doneCount: 2, running: 1 },
      tasks: [{ ...main, state: 'working' }, fix, other, canceled] }, true)
    const goal = within(screen.getByRole('region', { name: 'Case 概况' }))
    expect(goal.getByText(item.objective)).toBeTruthy()
    expect(goal.getByText('1 个会话运行中')).toBeTruthy()
    const progress = goal.getByRole('progressbar') as HTMLProgressElement
    expect([progress.value, progress.max]).toEqual([0, 1])
    fireEvent.click(goal.getByRole('button', { name: '前往会话 青禾' }))
    expect(openSession).toHaveBeenCalledWith(worker.id)
    fireEvent.click(screen.getByRole('button', { name: '暂停 Case' }))
    expect(toggle).toHaveBeenCalledWith(expect.objectContaining({ id: item.id }))
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }))
    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'task' }))
  })

  it('points to real blocked work without granting viewers write actions', () => {
    setup({ case: { ...item, status: 'active' }, tasks: [{ ...main, state: 'working' }] }, false,
      { ...worker, status: 'waiting_permission' })
    expect(screen.getByText('需要关注')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /等待授权 · 灯塔导航/ }))
    expect(screen.getByRole('dialog', { name: '任务详情' })).toBeTruthy()
    for (const name of ['指派任务', '暂停 Case', '新建任务']) expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it.each([
    { status: 'active', mainState: 'canceled', fixState: 'done', disabled: true, hint: '请先完成至少一项主任务。' },
    { status: 'active', mainState: 'done', fixState: 'working', disabled: true },
    { status: 'paused', mainState: 'done', fixState: 'done', disabled: true },
    { status: 'active', mainState: 'done', fixState: 'done', disabled: false, hint: '任务已结束，等待确认完成。' },
  ])('checks finalization against $status, main $mainState and repair $fixState', async ({ status, mainState, fixState, disabled, hint }) => {
    const tasks = [{ ...main, state: mainState }, { ...fix, state: fixState }]
    const { edit } = setup({ case: { ...item, status, taskCount: tasks.length, doneCount: tasks.filter(t => t.state === 'done').length }, tasks }, true)
    if (hint) expect(screen.getByText(hint)).toBeTruthy()
    if (disabled) expect(screen.queryByText(/等待确认完成/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    const action = await screen.findByRole('menuitem', { name: '完成 Case' }) as HTMLButtonElement
    expect(action.disabled).toBe(disabled)
    fireEvent.click(action)
    if (disabled) expect(edit).not.toHaveBeenCalled()
    else expect(edit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'finalize' }))
  })

  it.each(['open', 'active', 'paused'])('opens %s on the board and makes the timeline available before the first submission', status => {
    setup({ case: { ...item, status, taskCount: 1, doneCount: 0 }, tasks: [{ ...main, state: 'working', currentSubmissionId: undefined }] })
    expect(screen.getByRole('article', { name: main.title })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '时间线' }))
    expect(screen.getByText('还没有提交或复查记录。')).toBeTruthy()
    expect(screen.queryByRole('region', { name: '交付与验收' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '看板' }))
    expect(screen.getByRole('article', { name: main.title })).toBeTruthy()
  })

  it('keeps a live timeline across refreshes and joins a repair only after acceptance', () => {
    const reviewer = { ...worker, id: 'reviewer', title: '澄明' }
    const renderDetail = (status: string, state: string) => {
      const detail = parseBoardDetail({ case: { ...item, status, taskCount: 2, doneCount: state === 'done' ? 2 : 0 },
        tasks: [{ ...main, state }, { ...fix, state }], reviews: [feedback], submissions: [first, { ...second, resolves: [fix.id] }] })
      return <CaseTasks detail={detail} sessions={new Map([[worker.id, worker], [reviewer.id, reviewer]])} showTitle canEdit={false}
        openSession={vi.fn()} edit={vi.fn()} refresh={vi.fn()} toggle={vi.fn()} decisions={null} />
    }
    const page = render(renderDetail('active', 'in_review'))
    fireEvent.click(screen.getByRole('button', { name: '时间线' }))
    const history = () => screen.getByRole('list', { name: 'Case 时间线' })
    expect(within(history()).getByRole('button', { name: /提高可见度.*发现问题.*澄明/ })).toBeTruthy()
    expect(history().querySelectorAll('path[d*="C"]')).toHaveLength(1)
    expect(history().querySelector('.cs-end')).toBeNull()
    page.rerender(renderDetail('paused', 'done'))
    expect(history().querySelectorAll('path[d*="C"]')).toHaveLength(2)
    expect(history().querySelector('.cs-end')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '看板' }))
    page.rerender(renderDetail('succeeded', 'done'))
    expect(within(history()).getByText('冬季更新 · 已完成')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '看板' }))
    page.rerender(renderDetail('succeeded', 'done'))
    expect(screen.getByRole('article', { name: main.title })).toBeTruthy()
  })

  it('opens canceled work on the timeline with the actual submissions and a cancellation marker', () => {
    setup({ case: { ...item, status: 'canceled', taskCount: 2, doneCount: 0 },
      tasks: [{ ...main, state: 'canceled' }, canceled], submissions: [first] })
    const history = within(screen.getByRole('list', { name: 'Case 时间线' }))
    expect(history.getAllByRole('button')).toHaveLength(2)
    expect(history.getByText('冬季更新 · 已取消')).toBeTruthy()
    expect(history.queryByText(/已完成/)).toBeNull()
    expect(screen.queryByRole('region', { name: '交付与验收' })).toBeNull()
    fireEvent.click(history.getByRole('button', { name: /灯塔导航.*第 1 轮/ }))
    expect(within(screen.getByRole('dialog', { name: '任务详情' })).getByText(first.summary)).toBeTruthy()
  })

  it('shows only current main deliveries, follows the original review to the exact submission and preserves alternate views', () => {
    setup(data)
    const cards = within(screen.getByRole('region', { name: '交付与验收' }))
    expect(cards.getAllByRole('button')).toHaveLength(1)
    expect(cards.getByText('复查通过')).toBeTruthy()
    expect(cards.getByText(second.summary)).toBeTruthy()
    expect(cards.queryByText(first.summary)).toBeNull()
    const history = within(screen.getByRole('list', { name: 'Case 时间线' }))
    expect(history.getAllByRole('button').map(row => row.querySelector('time')?.dateTime)).toEqual([at(2), at(3), at(4), at(6), at(8)])
    expect(history.queryByText(canceled.title)).toBeNull()
    expect(history.queryByText(/^(主任务|审查修复|测试修复|复查修复)$/)).toBeNull()
    expect(history.getByRole('button', { name: /冬季更新.*已完成/ }).querySelector('.cs-end svg')).toBeTruthy()
    fireEvent.click(history.getByRole('button', { name: /提高可见度/ }))
    const fixPanel = within(screen.getByRole('dialog', { name: '任务详情' }))
    expect(fixPanel.getByText(feedback.summary)).toBeTruthy()
    expect(fixPanel.getByText('查看处理此问题的第 2 轮提交')).toBeTruthy()
    fireEvent.click(fixPanel.getByRole('button', { name: /来自「灯塔导航」的功能测试/ }))
    const panel = within(screen.getByRole('dialog', { name: '任务详情' }))
    expect(panel.getAllByText(/^ref-/).map(node => node.textContent)).toEqual(['ref-1', 'ref-2'])
    fireEvent.click(panel.getByRole('button', { name: '关闭窗口' }))
    fireEvent.click(screen.getByRole('button', { name: '依赖图' }))
    expect(screen.getByRole('region', { name: '任务依赖图' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '决策记录' }))
    expect(screen.getByText('决策内容')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '看板' }))
    expect(screen.getByText(canceled.title)).toBeTruthy()
  })

  it('draws only recorded origin and resolution links, even across intervening submissions', () => {
    const middle = { ...main, id: 'unrelated', title: '独立交付', currentSubmissionId: 's4' }
    const extra = { ...first, id: 's4', taskId: middle.id, createdAt: at(5) }
    const { rows } = caseHistory(parseBoardDetail({ ...data, tasks: [...data.tasks, middle], submissions: [...data.submissions, extra] }))
    expect(rows.map(row => row.lane)).toEqual([0, 1, 2, 0, 0, 0])
    const branches = (i: number) => rows[i].segments.filter(segment => segment.path.includes('C'))
    expect(branches(0)).toHaveLength(2)
    expect(branches(3)).toHaveLength(0)
    expect(branches(4)).toHaveLength(2)
    expect(branches(5)).toHaveLength(0)
  })

  it('colors parallel branches by lane independently of the review type', () => {
    const { rows } = caseHistory(parseBoardDetail(data))
    const custom = caseHistory(parseBoardDetail({ ...data, reviews: data.reviews.map(r => ({ ...r, key: 'custom' })) }))
    expect(rows[1].color).not.toEqual(rows[2].color)
    expect(custom.rows.map(row => row.color)).toEqual(rows.map(row => row.color))
    for (const i of [1, 2]) {
      expect(rows[0].segments.some(line => line.color === rows[i].color && line.path.includes('C'))).toBe(true)
      expect(rows[3].segments.some(line => line.color === rows[i].color && line.path.includes('C'))).toBe(true)
    }
  })

  it('does not infer approval, dates, or a branch connection for incomplete history', () => {
    setup({ ...data, submissions: [{ ...second, createdAt: undefined }], reviews: [] })
    expect(screen.queryByText('复查通过')).toBeNull()
    expect(screen.getByText('已提交')).toBeTruthy()
    const history = screen.getByRole('list', { name: 'Case 时间线' })
    expect(within(history).getByText('时间未记录')).toBeTruthy()
    expect(within(history).queryByText('复查修复')).toBeNull()
    expect(within(history).getByRole('button', { name: /提高可见度/ })).toBeTruthy()
    expect(within(history).getByRole('button', { name: /修复边缘锯齿/ })).toBeTruthy()
    expect(history.querySelector('path[d*="C"]')).toBeNull()
  })
})
