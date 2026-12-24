import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { publishKernelHintBatch } from './kernel-hints'
import { parseMessageInteraction } from './message-contract'
import { SessionQuestionCard } from './session-question-card'
import { SessionQuestionGate, SessionQuestionMark, SessionQuestionProvider } from './session-question-provider'
import { ToastProvider } from './toast'

const question = parseMessageInteraction({
  id: 'intr_a', ownerId: 'me', subjectKind: 'session', subjectId: 'ses_a', requestRef: 'ask_evt',
  caseStage: 'human', harnessQuestion: true, title: '会话提问', canRespond: true, createdAt: '2026-12-21T00:00:00Z',
  details: { questions: [{ question: '测试环境？', options: ['开发环境', '预发布环境'], multiple: false }] },
})
const configuration = parseMessageInteraction({
  id: 'intr_config', ownerId: 'me', subjectKind: 'session', subjectId: 'ses_a', requestRef: 'cfg_1',
  caseStage: 'human', title: '允许此会话配置自动化？', summary: '仅限当前项目。发布变更仍需确认。',
  scope: 'project', projectId: 'prj_a', status: 'open', canRespond: true, createdAt: '2026-12-21T00:00:00Z',
  details: { configurationAction: 'access', reason: '<b>查询已有消息渠道</b>', internalId: 'private' },
  options: [{ id: 'allow', name: '允许配置', externalAllowed: false }, { id: 'deny', name: '拒绝', externalAllowed: false }],
})
const permanent = { id: 'always', name: '永久允许', externalAllowed: false }
const persistentOptions = [permanent, ...configuration.options]
function fixture(items = [question]) {
  const index = vi.fn().mockResolvedValue(['ses_a'])
  const list = vi.fn().mockResolvedValue({ interactions: items })
  const reply = vi.fn().mockImplementation(async () => {
    index.mockResolvedValue([])
    list.mockResolvedValue({ interactions: [] })
    return { outcome: 'won' }
  })
  const api = { currentUser: { id: 'me' }, questionSessions: index, listMessageInteractions: list, respondMessageInteraction: reply } as unknown as PlatformApi
  function view(focused = true) {
    return <ToastProvider><SessionQuestionProvider api={api}>
      <SessionQuestionMark sessionId="ses_a" />
      <SessionQuestionGate sessionId="ses_a">
        <SessionQuestionCard api={api} sessionId="ses_a" focused={focused} />
      </SessionQuestionGate>
      <textarea aria-label="会话输入框" />
    </SessionQuestionProvider></ToastProvider>
  }
  return { index, list, reply, view }
}

function change(id = 'me') {
  act(() => publishKernelHintBatch({ hints: [{ kind: 'question', id, seq: 1 }] }))
}

describe('session questions', () => {
  it('requires an explicit web decision without stealing focus or treating a configuration request as a question', async () => {
    const { list, reply, view } = fixture([configuration])
    const { rerender } = render(view(false))
    await screen.findByRole('button', { name: '查看申请' })
    const composer = screen.getByRole('textbox', { name: '会话输入框' })
    composer.focus()
    rerender(view())
    await screen.findByRole('region', { name: '配置授权' })
    expect(document.activeElement).toBe(composer)
    const heading = screen.getByRole('heading', { name: configuration.title })
    expect(heading.closest('.question-inline-header')).toBeNull()
    expect(screen.getByRole('button', { name: '收起授权申请' }).closest('.question-inline-header')).toBeTruthy()
    expect(screen.getByText(configuration.summary)).toBeTruthy()
    expect(screen.getByText('<b>查询已有消息渠道</b>')).toBeTruthy()
    expect(screen.queryByText('private')).toBeNull()
    expect(screen.queryByRole('textbox', { name: '自定义回答' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '收起授权申请' }))
    change()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('region', { name: '配置授权' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看申请' }))
    expect(reply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '允许配置' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '配置授权' })).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_config', { optionId: 'allow', via: 'web' })
  })

  it('accepts permanent access only from the platform and preserves the temporary choice as primary', async () => {
    const { reply, view } = fixture([parseMessageInteraction({
      ...configuration, configurationRequest: true, options: persistentOptions,
    })])
    render(view())
    const button = await screen.findByRole('button', { name: '永久允许' })
    expect(screen.getByRole('button', { name: '允许配置' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy()
    fireEvent.click(button)
    await waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith('intr_config', { via: 'web', optionId: 'always' }))
  })

  it('keeps an invalid route decision visible for retry and only submits the chosen option', async () => {
    const route = { ...configuration, details: { configurationAction: 'route' }, title: '确认创建消息路由？' }
    const { reply, view } = fixture([route])
    reply.mockResolvedValueOnce({ outcome: 'invalid', detail: '请重新确认' })
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '拒绝' }))
    expect(await screen.findByText('请重新确认')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '配置授权' })).toBeNull())
    expect(reply.mock.calls).toEqual(Array(2).fill(['intr_config', { optionId: 'deny', via: 'web' }]))
  })

  it('does not submit a second decision when switching between requests during a pending approval', async () => {
    const { reply, view } = fixture([configuration, question])
    let finish!: () => void
    reply.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ outcome: 'won' }) }))
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '允许配置' }))
    fireEvent.click(screen.getByRole('button', { name: '回答问题' }))
    fireEvent.click(screen.getByRole('button', { name: '查看申请' }))
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_config', { optionId: 'allow', via: 'web' })
    await act(async () => finish())
  })

  it('does not offer malformed, expired or delegated approvals, even when another prompt is valid', async () => {
    const { reply, view } = fixture([question, ...[
      { ownerId: 'other' }, { subjectId: 'ses_b' }, { caseStage: 'case_owner' }, { requestRef: 'per_1' },
      { status: 'unknown' }, { expiresAt: '2020-01-01T00:00:00Z' }, { canRespond: undefined },
      { canRespond: 'false' }, { canRespond: false }, { details: { configurationAction: 'other' } },
      { summary: '' }, { options: [] }, { options: [configuration.options[0], configuration.options[0]] },
      { options: configuration.options.map(option => ({ ...option, name: undefined })) },
      { options: configuration.options.map(option => ({ ...option, externalAllowed: true })) },
      { options: persistentOptions },
      { configurationRequest: true, requestRef: 'perm_1', options: persistentOptions },
      { configurationRequest: true, details: { configurationAction: 'route' }, options: persistentOptions },
      { configurationRequest: true, options: [...configuration.options, { ...permanent, externalAllowed: true }] },
      { configurationRequest: true, options: [...configuration.options, { ...permanent, name: '拒绝' }] },
      { configurationRequest: true, options: [...configuration.options, { ...permanent, id: 'unexpected' }] },
    ].map((invalid, i) => parseMessageInteraction({ ...configuration, id: 'intr_invalid_' + i, ...invalid }))])
    render(view())
    await screen.findByRole('region', { name: '回答问题' })
    expect(screen.queryByText(configuration.title)).toBeNull()
    expect(screen.queryByRole('button', { name: '查看申请' })).toBeNull()
    expect(reply).not.toHaveBeenCalled()
  })

  it('expands inline only in a focused pane and leaves the composer draft and focus intact', async () => {
    const { list, reply, view } = fixture()
    const { rerender } = render(view(false))
    await screen.findByRole('button', { name: '回答问题' })
    expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull()
    const composer = screen.getByRole('textbox', { name: '会话输入框' })
    composer.focus()
    fireEvent.change(composer, { target: { value: '还在写的消息' } })
    rerender(view())
    await screen.findByRole('region', { name: '回答问题' })
    expect(screen.getByRole('heading', { name: '测试环境？' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '测试环境？' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(composer)
    fireEvent.click(screen.getByRole('button', { name: '收起问题' }))
    change()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull()
    expect(reply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '回答问题' }))
    fireEvent.click(screen.getByRole('radio', { name: '预发布环境' }))
    fireEvent.click(screen.getByText('提交回答'))
    await waitFor(() => expect(screen.queryByLabelText('有待决策的问题')).toBeNull())
    expect(screen.getByDisplayValue('还在写的消息')).toBe(composer)
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_a', { via: 'web', answerText: '1. 测试环境？\n[2] 预发布环境' })
  })

  it('answers native questions in order, with one raw choice or custom value per question', async () => {
    const native = parseMessageInteraction({
      ...question, details: { nativeRequestId: 'req_42', questions: [
        { question: '测试环境？', options: ['开发环境', '预发布环境'], multiple: true },
        { question: '测试范围？', options: ['注册', '登录'] },
        { question: '补充说明？', options: [] },
      ] },
    })
    expect(native.details.nativeRequestId).toBe('req_42')
    const { reply, view } = fixture([native])
    render(view())
    fireEvent.click(await screen.findByRole('radio', { name: '开发环境' }))
    fireEvent.click(screen.getByRole('radio', { name: '预发布环境' }))
    fireEvent.click(screen.getByRole('button', { name: '下一题' }))
    fireEvent.click(screen.getByRole('radio', { name: '注册' }))
    fireEvent.change(screen.getByRole('textbox', { name: '自定义回答' }), { target: { value: '  首次登录  ' } })
    fireEvent.click(screen.getByRole('button', { name: '下一题' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '提交回答' }).disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: '自定义回答' }), { target: { value: '桌面、手机\n保留截图' } })
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_a', {
      questionAnswers: [['预发布环境'], ['首次登录'], ['桌面、手机\n保留截图']], via: 'web',
    })
  })

  it('keeps Case answers in plain text even if the details include a native request ID', async () => {
    const { reply, view } = fixture([{
      ...question, scope: 'project', projectId: 'p1', workCaseId: 'case_1', requestRef: 'agentmsg_1',
      harnessQuestion: false, details: { nativeRequestId: 'req_1' },
    }])
    render(view())
    fireEvent.change(await screen.findByRole('textbox', { name: '自定义回答' }), { target: { value: '  先测试  ' } })
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_a', { answerText: '先测试', via: 'web' })
  })

  it('keeps long question text independent of timing, progress and collapse controls', async () => {
    const title = '确认切换以下配置后，哪些界面需要重新检查？\n' + 'theme.component.navigation.'.repeat(5)
    const { view, reply } = fixture([{ ...question, details: { questions: [
      { question: title, options: ['首页', '设置'], multiple: true },
      { question: '如何验收？', options: [], multiple: false },
    ] } }])
    render(view())
    const heading = await screen.findByRole('heading', { name: /确认切换以下配置/ })
    const header = screen.getByRole('button', { name: '收起问题' }).closest('.question-inline-header')
    expect(header).toBeTruthy()
    expect(header?.contains(heading)).toBe(false)
    expect(header?.contains(screen.getByText('1 / 2'))).toBe(true)
    expect(header?.contains(screen.getByText('多选'))).toBe(true)
    const timing = screen.getByText(/等你回答 · 累计/)
    expect(header?.contains(timing)).toBe(true)
    expect(screen.getByRole('group', { name: /确认切换以下配置/ }).getAttribute('aria-labelledby')).toBe(heading.id)
    fireEvent.click(screen.getByRole('checkbox', { name: '设置' }))
    fireEvent.click(timing)
    expect(timing.closest('details')?.open).toBe(true)
    expect(screen.getByRole('checkbox', { name: '设置', checked: true })).toBeTruthy()
    expect(heading.textContent).toBe(title)
    expect(reply).not.toHaveBeenCalled()
  })

  it('keeps the active step, choices and notes across collapse and live updates', async () => {
    const multi = { ...question, details: { questions: [
      { question: '测试环境？', options: ['开发环境', '预发布环境'], multiple: false },
      { question: '测试范围？', options: ['注册', '登录'], multiple: true },
    ] } }
    const { list, reply, view } = fixture([multi])
    render(view())
    fireEvent.click(await screen.findByRole('radio', { name: '开发环境' }))
    fireEvent.click(screen.getByRole('button', { name: '下一题' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '登录' }))
    fireEvent.change(screen.getByRole('textbox', { name: '自定义回答' }), { target: { value: '另测找回密码' } })
    fireEvent.click(screen.getByRole('button', { name: '收起问题' }))
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '回答问题' }))
    list.mockResolvedValue({ interactions: [{ ...multi, version: multi.version + 1 }] })
    change()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('checkbox', { name: '登录', checked: true })).toBeTruthy()
    expect(screen.getByDisplayValue('另测找回密码')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith('intr_a', {
      answerText: '1. 测试环境？\n[1] 开发环境\n\n2. 测试范围？\n[2] 登录、另测找回密码', via: 'web',
    })
  })

  it('lets Escape close the inline form only outside IME composition', async () => {
    const { reply, view } = fixture()
    render(view())
    const field = await screen.findByRole('textbox', { name: '自定义回答' })
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('region', { name: '回答问题' })).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull()
    expect(screen.getByRole('button', { name: '回答问题' })).toBeTruthy()
    expect(reply).not.toHaveBeenCalled()
  })

  it('allows early human intervention and closes on another device’s answer', async () => {
    const { index, list, reply, view } = fixture([{ ...question, caseStage: 'parent_session' }])
    render(view())
    const button = await screen.findByText('我来回答')
    expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull()
    fireEvent.click(button)
    expect(screen.getByRole('region', { name: '回答问题' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    change('someone_else')
    expect(index).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
    index.mockResolvedValue([])
    list.mockResolvedValue({ interactions: [] })
    change()
    await waitFor(() => expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull())
    expect(screen.queryByLabelText('有待决策的问题')).toBeNull()
    expect(reply).not.toHaveBeenCalled()
  })

  it('does not render a permission, unverified question, another owner or another session', async () => {
    const { list, view } = fixture([
      { ...question, options: [{ id: 'allow', name: '允许', externalAllowed: false }] },
      { ...question, harnessQuestion: false },
      { ...question, ownerId: 'other' },
      { ...question, subjectId: 'ses_b' },
      { ...question, details: { questions: [{}] } },
    ])
    render(view())
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: '回答问题' })).toBeNull()
    expect(screen.queryByRole('region', { name: '回答问题' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
