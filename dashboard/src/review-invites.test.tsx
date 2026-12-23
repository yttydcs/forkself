import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import type { ReviewInvite } from './attachment-review-contract'
import { ReviewInvites } from './review-invites'
import type { ProjectDetail } from './types'

const target = { sessionId: 'session_1', assetId: 'asset_1' }
const owner = { id: 'owner', name: '所有者', email: 'owner@example.org' }
const timestamp = '2026-12-08T00:00:00Z'
const project: ProjectDetail = {
  project: { id: 'p1', ownerId: owner.id, myRole: 'owner', name: '原型', createdAt: timestamp, updatedAt: timestamp },
  members: [
    { user: owner, role: 'owner', joinedAt: timestamp },
    { user: { id: 'member_1', name: '小陈', email: 'chen@example.org' }, role: 'editor', joinedAt: timestamp },
    { user: { id: 'member_2', name: '小王', email: 'wang@example.org' }, role: 'viewer', joinedAt: timestamp },
  ],
  locations: [],
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string | RegExp) => fireEvent.click(button(name))
function choose(label: RegExp, name: string) {
  click(label)
  fireEvent.click(screen.getByRole('option', { name }))
}

function setup(projectId?: string, invites: ReviewInvite[] = [], loading = false) {
  const api = new PlatformApi('https://controller.example')
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue(owner)
  const members = vi.spyOn(api, 'project').mockResolvedValue(project)
  const create = vi.spyOn(api, 'createReviewInvite').mockImplementation(async (_, input) => ({
    invite: {
      id: 'invite_1', scope: input.scope, audience: input.audience ?? 'all', memberIds: input.memberIds ?? [],
      contentMode: input.contentMode, permission: input.permission, maxViews: input.maxViews, viewCount: 0,
      expiresAt: input.expiresInHours ? '2099-12-24T00:00:00Z' : undefined,
    },
    token: (input.scope === 'public' ? 'arvtok_' : 'arptok_') + 'a'.repeat(32),
  }))
  const revoke = vi.spyOn(api, 'revokeReviewInvite').mockResolvedValue()
  const props = { api, target, projectId, invites, refresh: vi.fn(), close: vi.fn() }
  return { ...render(<ReviewInvites {...props} loading={loading} />), create, revoke, members, props }
}

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('review invitations', () => {
  it('keeps a single labelled modal through loading and retry, then restores focus to the opener', async () => {
    render(<button>分享</button>)
    const opener = button('分享')
    opener.focus()
    const { props, rerender, unmount } = setup('p1', [], true)
    const dialog = screen.getByRole('dialog', { name: '分享预览' })
    expect(screen.getByRole('status').textContent).toContain('加载分享设置')
    expect(screen.queryByRole('button', { name: '创建只读链接' })).toBeNull()
    rerender(<ReviewInvites {...props} loading error="加载失败" />)
    expect(screen.getByRole('dialog', { name: '分享预览' })).toBe(dialog)
    expect(screen.getByRole('alert').textContent).toContain('加载失败')
    expect(screen.queryByRole('status')).toBeNull()
    button('重试').focus()
    click('重试')
    expect(props.refresh).toHaveBeenCalledOnce()
    rerender(<ReviewInvites {...props} />)
    expect(screen.getByRole('dialog', { name: '分享预览' })).toBe(dialog)
    expect(document.activeElement).toBe(button('项目全员'))
    unmount()
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })

  it('uses the common share dialog and closes without creating a link', () => {
    const { create, props } = setup('p1')
    const dialog = screen.getByRole('dialog', { name: '分享预览' })
    expect(dialog.classList.contains('dialog-wide')).toBe(true)
    click('关闭')
    expect(props.close).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
  })

  it('defaults to project-only read access and copies only the new link with its fragment token', async () => {
    window.history.replaceState(null, '', '/app/?share=old#private')
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const { create, members, props } = setup('p1')
    expect(button('项目全员').getAttribute('aria-pressed')).toBe('true')
    expect(members).not.toHaveBeenCalled()
    click('创建只读链接')
    const expected = `${window.location.origin}/app/?preview=review#review=arptok_${'a'.repeat(32)}`
    await screen.findByDisplayValue(expected)
    expect(create).toHaveBeenCalledExactlyOnceWith(target, {
      scope: 'project', audience: 'all', contentMode: 'live', permission: 'view', expiresInHours: 168,
    }, expect.any(AbortSignal))
    expect(props.refresh).toHaveBeenCalledOnce()
    expect(writeText).not.toHaveBeenCalled()
    click('复制')
    await screen.findByText('已复制')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(expected)
  })

  it('requires verified project members, permits retry and includes only explicitly selected IDs', async () => {
    const { create, members } = setup('p1')
    members.mockRejectedValueOnce(new Error('成员加载失败'))
    click('指定成员')
    expect((await screen.findByRole('alert')).textContent).toContain('成员加载失败')
    expect(button('创建只读链接').disabled).toBe(true)
    click('重试')
    const chen = await screen.findByRole('checkbox', { name: /小陈/ })
    expect(members).toHaveBeenCalledWith('p1', expect.any(AbortSignal))
    expect(screen.queryByRole('checkbox', { name: /所有者/ })).toBeNull()
    fireEvent.click(chen)
    choose(/^链接权限/, '可标注')
    choose(/^链接有效期/, '1 小时')
    choose(/^阅读次数上限/, '10 次')
    expect(screen.getByText(/每次打开或刷新/)).toBeTruthy()
    click('创建标注链接')
    await screen.findByLabelText('邀请链接')
    expect(create.mock.calls[0][1]).toEqual({
      scope: 'project', audience: 'members', memberIds: ['member_1'], contentMode: 'live',
      permission: 'comment', expiresInHours: 1, maxViews: 10,
    })
  })

  it('clears private member IDs when switching to a public snapshot and forces view-only access', async () => {
    const { create } = setup('p1')
    click('指定成员')
    fireEvent.click(await screen.findByRole('checkbox', { name: /小王/ }))
    click('持链接者')
    expect(screen.getByText(/无需登录/)).toBeTruthy()
    choose(/^链接权限/, '可标注')
    choose(/^内容范围/, '静态快照')
    expect(button(/^链接权限/).disabled).toBe(true)
    choose(/^链接有效期/, '永久有效')
    choose(/^阅读次数上限/, '1 次')
    click('创建只读链接')
    await screen.findByLabelText('邀请链接')
    expect(create.mock.calls[0][1]).toEqual({
      scope: 'public', contentMode: 'snapshot', permission: 'view', expiresInHours: 0, maxViews: 1,
    })
  })

  it('defaults to public without a project, validates custom limits and allows the upper bound', async () => {
    const { create, members } = setup()
    expect(screen.queryByRole('button', { name: '指定成员' })).toBeNull()
    choose(/^阅读次数上限/, '自定义')
    const field = screen.getByLabelText('自定义阅读次数')
    for (const value of ['', '0', '-5', '1.5', '1000001']) {
      fireEvent.change(field, { target: { value } })
      expect(button('创建只读链接').disabled).toBe(true)
    }
    fireEvent.change(field, { target: { value: '1000000' } })
    click('创建只读链接')
    await screen.findByLabelText('邀请链接')
    expect(create.mock.calls[0][1]).toEqual({
      scope: 'public', contentMode: 'live', permission: 'view', expiresInHours: 168, maxViews: 1_000_000,
    })
    expect(members).not.toHaveBeenCalled()
  })

  it('lists usage and revokes a link, removing its one-time copy field', async () => {
    const { props, create, rerender, revoke } = setup()
    click('创建只读链接')
    await screen.findByLabelText('邀请链接')
    const { invite } = await create.mock.results[0].value
    rerender(<ReviewInvites {...props} invites={[{ ...invite, viewCount: 1, maxViews: 10 }]} />)
    expect(screen.getByText(/已打开 1 \/ 10 次/)).toBeTruthy()
    expect(screen.getByLabelText('邀请链接')).toBeTruthy()
    click('撤销')
    await waitFor(() => expect(screen.queryByLabelText('邀请链接')).toBeNull())
    expect(revoke).toHaveBeenCalledWith(target, invite.id, expect.any(AbortSignal))
    expect(props.refresh).toHaveBeenCalledTimes(2)
  })

  it.each(['expired', 'exhausted', 'revoked'])('hides the copy field when a refresh shows a link is %s', async reason => {
    const { props, create, rerender } = setup()
    click('创建只读链接')
    await screen.findByLabelText('邀请链接')
    const { invite } = await create.mock.results[0].value
    rerender(<ReviewInvites {...props} invites={[invite]} />)
    expect(screen.getByLabelText('邀请链接')).toBeTruthy()
    const invites = reason === 'revoked' ? [] : [reason === 'expired'
      ? { ...invite, expiresAt: '2000-01-01T00:00:00Z' }
      : { ...invite, viewCount: 1, maxViews: 1 }]
    rerender(<ReviewInvites {...props} invites={invites} />)
    expect(screen.queryByLabelText('邀请链接')).toBeNull()
    if (reason === 'exhausted') expect(screen.getByText('次数已用完')).toBeTruthy()
    if (reason === 'expired') expect(screen.getByText('已过期')).toBeTruthy()
  })

  it('freezes controls while creating and ignores a late result from a different file', async () => {
    const { props, create, rerender } = setup('p1')
    let finish!: () => void
    create.mockImplementationOnce(() => new Promise((_, reject) => { finish = () => reject(new Error('旧文件')) }))
    click('创建只读链接')
    expect(button('持链接者').disabled).toBe(true)
    expect(button(/^链接权限/).disabled).toBe(true)
    expect(button(/^阅读次数上限/).disabled).toBe(true)
    expect(button('关闭窗口').disabled).toBe(true)
    expect(button('关闭').disabled).toBe(true)
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(props.close).not.toHaveBeenCalled()
    rerender(<ReviewInvites {...props} target={{ ...target, assetId: 'other' }} />)
    expect(create.mock.calls[0][2]?.aborted).toBe(true)
    await act(async () => finish())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(props.refresh).not.toHaveBeenCalled()
  })

  it('protects an in-flight revocation from Escape and restores closing when it finishes', async () => {
    const invite: ReviewInvite = {
      id: 'invite_2', scope: 'public', audience: 'all', memberIds: [], permission: 'comment', contentMode: 'live', viewCount: 0,
    }
    const { props, revoke } = setup(undefined, [invite])
    let finish!: () => void
    revoke.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    click('撤销')
    expect(button('关闭窗口').disabled).toBe(true)
    expect(button('关闭').disabled).toBe(true)
    const dialog = screen.getByRole('dialog', { name: '分享预览' })
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(props.close).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(button('关闭').disabled).toBe(false)
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(props.close).toHaveBeenCalledOnce()
  })
})
