import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthEntryPage } from './auth-page'
import { canCreateProjectSession, canManageProject, consumeInviteFragment, roleLabels } from './composer-helpers'
import { HarnessesView } from './management-views'
import { AcceptInviteModal, CreateProjectModal, ProjectView } from './project-view'
import type { InspectResult, Machine, Project, ProjectDetail } from './types'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const machine: Machine = {
  id: 'm-1',
  ownerId: 'u-owner',
  name: '开发机',
  os: 'linux',
  arch: 'amd64',
  version: '1',
  instanceId: 'i-1',
  capacity: 2,
  roots: ['/srv/repo'],
  harnesses: [
    { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities },
    { id: 'acp-agent', name: 'Claude ACP', protocol: 'acp', available: true, capabilities },
  ],
  lastSeen: '2026-11-28T00:00:00Z',
  online: true,
  revoked: false,
}
const project: Project = {
  id: 'proj-1',
  name: '核心仓库',
  ownerId: 'u-owner',
  createdAt: '2026-11-28T00:00:00Z',
  updatedAt: '2026-11-28T00:00:00Z',
  myRole: 'owner',
}
const detail: ProjectDetail = {
  project,
  members: [
    { user: { id: 'u-owner', name: 'Owner', email: 'owner@example.com' }, role: 'owner', joinedAt: '2026-11-28T00:00:00Z' },
    { user: { id: 'u-editor', name: 'Editor', email: 'editor@example.com' }, role: 'editor', joinedAt: '2026-11-28T00:00:00Z' },
  ],
  locations: [{ id: 'loc-1', projectId: 'proj-1', machineId: 'm-1', cwd: '/srv/repo', name: '主仓', createdAt: '2026-11-28T00:00:00Z' }],
  invitations: [],
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('invite fragment scrubbing and auth entry', () => {
  it('consumes #invite= fragments and immediately clears the URL hash without storage', () => {
    const replaceState = vi.fn()
    const storage = vi.spyOn(Storage.prototype, 'setItem')
    const token = consumeInviteFragment(
      { hash: '#invite=secret-invite-123', pathname: '/', search: '?view=1' },
      { replaceState },
    )
    expect(token).toBe('secret-invite-123')
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?view=1')
    expect(storage).not.toHaveBeenCalled()
  })

  it('collapses setupRequired into bootstrap without tab/invite hijacking, validates password confirmation, and uses modal advanced settings', async () => {
    const onBootstrap = vi.fn().mockResolvedValue(undefined)
    const onRegister = vi.fn().mockResolvedValue(undefined)
    const onPreviewInvite = vi.fn().mockResolvedValue({
      project: { id: 'proj-1', name: '核心仓库' },
      role: 'editor',
      email: 'guest@example.com',
      expiresAt: '2026-12-05T00:00:00Z',
    })

    const view = render(
      <AuthEntryPage
        authStatus={{ setupRequired: true, registration: 'invitation', loginMethods: ['password'] }}
        statusLoading={false}
        statusError={null}
        initialInviteToken="hijack-token"
        onRetryStatus={vi.fn()}
        onLogin={vi.fn()}
        onBootstrap={onBootstrap}
        onRegister={onRegister}
        onPreviewInvite={onPreviewInvite}
        onLegacyConnect={vi.fn()}
      />,
    )

    // Bootstrap collapses tabs and ignores initialInviteToken
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tab', { name: '登录' })).toBeNull()
    expect(onPreviewInvite).not.toHaveBeenCalled()

    const ownerProofInput = screen.getByLabelText(/^现有管理令牌/) as HTMLInputElement
    expect(ownerProofInput.placeholder).not.toMatch(/(?:AI_BUILDER|FORKSELF)_ADMIN_TOKEN/)

    const bootstrapPasswordInput = screen.getByLabelText(/^密码/) as HTMLInputElement
    const confirmInput = screen.getByLabelText(/^确认密码/) as HTMLInputElement
    expect(bootstrapPasswordInput.minLength).toBe(15)
    expect(bootstrapPasswordInput.maxLength).toBe(128)
    expect(bootstrapPasswordInput.placeholder).toBe('15 至 128 位字符')

    // Password visibility toggle
    fireEvent.click(screen.getByRole('button', { name: '显示密码' }))
    expect(bootstrapPasswordInput.type).toBe('text')
    fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }))
    expect(bootstrapPasswordInput.type).toBe('password')

    fireEvent.change(ownerProofInput, { target: { value: 'owner-secret' } })
    fireEvent.change(screen.getByLabelText(/^显示名称/), { target: { value: '   ' } })
    fireEvent.change(screen.getByLabelText(/^邮箱/), { target: { value: 'admin@example.com' } })
    fireEvent.change(bootstrapPasswordInput, { target: { value: 'valid-password-15chars' } })
    fireEvent.change(confirmInput, { target: { value: 'valid-password-15chars' } })
    fireEvent.click(screen.getByRole('button', { name: '完成初始化并进入' }))
    await screen.findByText('请输入显示名称。')
    expect(onBootstrap).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/^显示名称/), { target: { value: 'Admin' } })
    fireEvent.change(bootstrapPasswordInput, { target: { value: 'too-short-pass' } })
    fireEvent.change(confirmInput, { target: { value: 'too-short-pass' } })
    fireEvent.click(screen.getByRole('button', { name: '完成初始化并进入' }))
    await screen.findByText('新密码长度需为 15 至 128 个字符。')

    fireEvent.change(bootstrapPasswordInput, { target: { value: 'valid-password-15chars' } })
    fireEvent.change(confirmInput, { target: { value: 'different-password-15' } })
    fireEvent.click(screen.getByRole('button', { name: '完成初始化并进入' }))
    await screen.findByText('两次输入的密码不一致。')
    expect(onBootstrap).not.toHaveBeenCalled()

    fireEvent.change(confirmInput, { target: { value: 'valid-password-15chars' } })
    fireEvent.click(screen.getByRole('button', { name: '完成初始化并进入' }))
    await waitFor(() => expect(onBootstrap).toHaveBeenCalledWith(
      { email: 'admin@example.com', name: 'Admin', password: 'valid-password-15chars', rememberMe: true },
      'owner-secret',
    ))

    // Normal mode: login + advanced settings modal
    const onLogin = vi.fn(async () => {})
    view.rerender(
      <AuthEntryPage
        authStatus={{ setupRequired: false, registration: 'invitation', loginMethods: ['password'] }}
        statusLoading={false}
        statusError={null}
        initialInviteToken={null}
        onRetryStatus={vi.fn()}
        onLogin={onLogin}
        onBootstrap={vi.fn()}
        onRegister={onRegister}
        onPreviewInvite={onPreviewInvite}
        onLegacyConnect={vi.fn()}
      />,
    )
    expect(screen.getByRole('tabpanel')).toBeTruthy()
    expect(screen.queryByLabelText(/^Controller 地址/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '高级连接设置' }))
    const connectDialog = screen.getByRole('dialog', { name: '高级连接设置' })
    expect((within(connectDialog).getByLabelText(/^管理令牌/) as HTMLInputElement).placeholder).not.toMatch(/(?:AI_BUILDER|FORKSELF)_ADMIN_TOKEN/)
    expect(within(connectDialog).queryByRole('button', { name: '断开连接' })).toBeNull()
    fireEvent.click(within(connectDialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '高级连接设置' })).toBeNull()

    const loginPasswordInput = screen.getByLabelText(/^密码/) as HTMLInputElement
    expect(loginPasswordInput.hasAttribute('minlength')).toBe(false)
    expect(loginPasswordInput.hasAttribute('maxlength')).toBe(false)
    expect(loginPasswordInput.placeholder).toBe('输入登录密码')
    fireEvent.change(screen.getByLabelText(/^邮箱/), { target: { value: 'typed-earlier@example.com' } })
    fireEvent.change(loginPasswordInput, { target: { value: 'legacy8' } })
    const rememberMe = screen.getByRole('checkbox', { name: '保持登录' }) as HTMLInputElement
    expect(rememberMe.checked).toBe(true)
    expect(screen.getByText('30 天未使用将自动退出')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '登录工作台' }))
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith('typed-earlier@example.com', 'legacy8', true))
    fireEvent.click(rememberMe)
    expect(screen.getByText('12 小时后退出')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '登录工作台' }))
    await waitFor(() => expect(onLogin).toHaveBeenLastCalledWith('typed-earlier@example.com', 'legacy8', false))

    // Switch to 受邀注册 via keyboard navigation and verify email auto-fill overwrites prior login email + mismatch hint
    fireEvent.keyDown(screen.getByRole('tab', { name: '登录' }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: '受邀注册' }).getAttribute('aria-selected')).toBe('true')

    fireEvent.change(screen.getByLabelText(/^邀请链接或凭据/), { target: { value: 'inv-abc' } })
    await screen.findByText('将加入项目：核心仓库')
    expect(onPreviewInvite).toHaveBeenCalledTimes(1)
    expect((screen.getByLabelText(/^邮箱/) as HTMLInputElement).value).toBe('guest@example.com')

    fireEvent.change(screen.getByLabelText(/^显示名称/), { target: { value: 'Guest' } })
    fireEvent.change(screen.getByLabelText(/^邮箱/), { target: { value: 'wrong@example.com' } })
    expect(screen.getByText(/与当前输入的邮箱不一致/)).toBeTruthy()
    const submitRegister = screen.getByRole('button', { name: '创建账户并接受邀请' }) as HTMLButtonElement
    expect(submitRegister.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText(/^邮箱/), { target: { value: 'guest@example.com' } })
    const registerPasswordInput = screen.getByLabelText(/^密码/) as HTMLInputElement
    const registerConfirmInput = screen.getByLabelText(/^确认密码/) as HTMLInputElement
    fireEvent.change(registerPasswordInput, { target: { value: 'valid-password-15chars' } })
    fireEvent.change(registerConfirmInput, { target: { value: 'valid-password-15chars' } })
    expect(submitRegister.disabled).toBe(false)
    fireEvent.click(submitRegister)
    await waitFor(() => expect(onRegister).toHaveBeenCalledWith({
      email: 'guest@example.com',
      name: 'Guest',
      password: 'valid-password-15chars',
      inviteToken: 'inv-abc',
      rememberMe: false,
    }))
  })

  it('debounces invite preview, clears stale preview on input change, and disables register submit while previewing or failing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const previewGate = deferred<{ project: { id: string; name: string }; role: 'editor'; email?: string; expiresAt: string }>()
    const onPreviewInvite = vi.fn()
      .mockResolvedValueOnce({
        project: { id: 'proj-1', name: '初始项目' },
        role: 'editor',
        expiresAt: '2026-12-05T00:00:00Z',
      })
      .mockImplementationOnce(() => previewGate.promise)

    render(
      <AuthEntryPage
        authStatus={{ setupRequired: false, registration: 'invitation', loginMethods: ['password'] }}
        statusLoading={false}
        statusError={null}
        initialInviteToken="inv-first"
        onRetryStatus={vi.fn()}
        onLogin={vi.fn()}
        onBootstrap={vi.fn()}
        onRegister={vi.fn()}
        onPreviewInvite={onPreviewInvite}
        onLegacyConnect={vi.fn()}
      />,
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(260)
    })
    expect(screen.getByText('将加入项目：初始项目')).toBeTruthy()

    // Editing invite input immediately clears stale preview and debounces 250ms
    fireEvent.change(screen.getByLabelText(/^邀请链接或凭据/), { target: { value: 'inv-second' } })
    expect(screen.queryByText('将加入项目：初始项目')).toBeNull()
    expect(onPreviewInvite).toHaveBeenCalledTimes(1)
    const submitBtn = screen.getByRole('button', { name: '创建账户并接受邀请' }) as HTMLButtonElement
    expect(submitBtn.disabled).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(260)
    })
    expect(onPreviewInvite).toHaveBeenCalledTimes(2)
    expect(onPreviewInvite).toHaveBeenLastCalledWith('inv-second')
    expect(submitBtn.disabled).toBe(true)

    await act(async () => {
      previewGate.reject(new Error('邀请已失效'))
    })
    await screen.findByText('邀请已失效')
    expect(submitBtn.disabled).toBe(true)

    // Switching tab clears stale previewError
    fireEvent.click(screen.getByRole('tab', { name: '登录' }))
    expect(screen.queryByText('邀请已失效')).toBeNull()
  })
})

describe('ProjectView RBAC, modals, ConfirmDialogs, and bug fixes', () => {
  it('opens modals for directory binding and invitation creation, copies with toast, and enforces RBAC', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const onAddLocation = vi.fn().mockResolvedValue(undefined)
    const onCreateInvitation = vi.fn().mockResolvedValue({
      invitation: {
        id: 'inv-1',
        projectId: 'proj-1',
        role: 'editor',
        createdAt: '2026-11-28T00:00:00Z',
        expiresAt: '2026-12-05T00:00:00Z',
      },
      inviteToken: 'single-use-secret',
    })

    const view = render(
      <ProjectView
        project={project}
        detail={detail}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[{
          id: 's-active',
          projectId: 'proj-1',
          machineId: 'm-1',
          harnessId: 'codex',
          cwd: '/srv/repo',
          title: '进行中对话',
          status: 'idle',
          capabilities,
          createdAt: '2026-11-28T00:00:00Z',
          updatedAt: '2026-11-28T00:00:00Z',
        }]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={onAddLocation}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
      />,
    )

    expect(screen.getByRole('tab', { name: '概览' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText(/受信任的远程执行伙伴/)).toBeNull()
    expect(screen.queryByText(/不伪装操作系统级文件隔离/)).toBeNull()
    expect(screen.queryByRole('button', { name: '查看说明' })).toBeNull()
    expect((screen.getByRole('button', { name: '移除目录 /srv/repo' }) as HTMLButtonElement).disabled).toBe(true)

    // Bind directory modal allows clearing locCwd freely (no snap-back deadlock)
    fireEvent.click(screen.getByRole('button', { name: '绑定执行目录' }))
    const bindDialog = screen.getByRole('dialog', { name: '绑定执行目录' })
    const cwdInput = within(bindDialog).getByLabelText(/^目录路径/) as HTMLInputElement
    expect(cwdInput.value).toBe('/srv/repo')
    fireEvent.change(cwdInput, { target: { value: '' } })
    expect(cwdInput.value).toBe('')
    expect((within(bindDialog).getByRole('button', { name: '绑定目录' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(cwdInput, { target: { value: '/srv/repo/sub' } })
    fireEvent.change(within(bindDialog).getByLabelText(/^目录名称/), { target: { value: '子目录' } })
    fireEvent.click(within(bindDialog).getByRole('button', { name: '绑定目录' }))
    await waitFor(() => expect(onAddLocation).toHaveBeenCalledWith('proj-1', {
      machineId: 'm-1',
      cwd: '/srv/repo/sub',
      name: '子目录',
    }))
    await screen.findByText('已绑定执行目录')

    // Switch to 成员 tab & open invitation modal
    fireEvent.click(screen.getByRole('tab', { name: '成员' }))
    const memberSection = screen.getByRole('region', { name: '项目成员' })
    expect(within(memberSection).queryByRole('button', { name: '查看说明' })).toBeNull()

    // Invite modal shows .success-line + .token-field and copies with Toast
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))
    const inviteDialog = screen.getByRole('dialog', { name: '生成邀请链接' })
    fireEvent.click(within(inviteDialog).getByRole('button', { name: /^受邀权限/ }))
    const roleListbox = screen.getByRole('listbox')
    expect(within(roleListbox).getByText(/在项目已关联机器上新建会话/)).toBeTruthy()
    expect(within(roleListbox).getByText(/调整项目设置、管理成员与邀请/)).toBeTruthy()
    expect(within(roleListbox).getByText(/查看项目内公开给自己或全员的会话/)).toBeTruthy()
    fireEvent.click(within(roleListbox).getByRole('option', { name: /可新建 \(editor\)/ }))
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '创建邀请链接' }))
    await within(inviteDialog).findByDisplayValue('https://workspace.example/#invite=single-use-secret')
    expect(inviteDialog.querySelector('.success-line')).toBeTruthy()
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '复制链接' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://workspace.example/#invite=single-use-secret'))
    await screen.findByText('已复制邀请链接')
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '完成' }))

    // Viewer RBAC
    view.rerender(
      <ProjectView
        project={{ ...project, myRole: 'viewer' }}
        detail={detail}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-viewer"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
      />,
    )
    expect(screen.queryByRole('region', { name: '项目邀请' })).toBeNull()
    expect((screen.getByRole('button', { name: '新建项目对话' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('fixes duplicate unnamed location tags, selects first online location, detects expired invitations, prevents loading flash, and resets state across project switches', async () => {
    const offlineMachine: Machine = { ...machine, id: 'm-off', name: '离线机', online: false }
    const onlineMachine: Machine = { ...machine, id: 'm-on', name: '在线机', online: true }
    const multiDetail: ProjectDetail = {
      project,
      members: detail.members,
      locations: [
        { id: 'loc-off', projectId: 'proj-1', machineId: 'm-off', cwd: '/srv/offline', createdAt: '2026-11-28T00:00:00Z' },
        { id: 'loc-on', projectId: 'proj-1', machineId: 'm-on', cwd: '/srv/online-app', createdAt: '2026-11-28T00:00:00Z' },
      ],
      invitations: [
        { id: 'inv-expired', projectId: 'proj-1', role: 'viewer', createdAt: '2026-11-01T00:00:00Z', expiresAt: '2026-11-02T00:00:00Z', usedCount: 0 },
        { id: 'inv-active', projectId: 'proj-1', role: 'editor', email: 'active@example.com', createdAt: '2026-11-28T00:00:00Z', expiresAt: '2099-12-05T00:00:00Z', usedCount: 0 },
      ],
    }

    const onStartChat = vi.fn()
    const onCreateInvitation = vi.fn().mockResolvedValue({
      invitation: { id: 'inv-new', projectId: 'proj-1', role: 'editor', createdAt: '2026-11-28T00:00:00Z', expiresAt: '2099-12-05T00:00:00Z' },
      inviteToken: 'secret-proj-1',
    })
    const onRemoveLocation = vi.fn().mockRejectedValueOnce(new Error('移除失败')).mockResolvedValueOnce(undefined)
    const onRemoveMember = vi.fn().mockResolvedValue(undefined)
    const onRevokeInvitation = vi.fn().mockResolvedValue(undefined)

    // Loading state without detail does not flash empty state
    const view = render(
      <ProjectView
        project={project}
        detail={undefined}
        detailLoading={true}
        detailError={null}
        machines={[]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={onStartChat}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={onRemoveLocation}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={onRevokeInvitation}
        onRemoveMember={onRemoveMember}
      />,
    )
    expect(screen.getByText('正在加载项目配置…')).toBeTruthy()
    expect(screen.queryByText(/尚未绑定任何执行目录/)).toBeNull()

    // Loaded with offline machine only -> guides user to enroll machine
    view.rerender(
      <ProjectView
        project={project}
        detail={{ ...multiDetail, locations: [multiDetail.locations[0]] }}
        detailLoading={false}
        detailError={null}
        machines={[offlineMachine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={onStartChat}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={onRemoveLocation}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={onRevokeInvitation}
        onRemoveMember={onRemoveMember}
      />,
    )
    expect(screen.getByText(/请先接入机器/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '新建项目对话' }) as HTMLButtonElement).disabled).toBe(true)

    // Loaded with offline[0] + online[1]
    view.rerender(
      <ProjectView
        project={project}
        detail={multiDetail}
        detailLoading={false}
        detailError={null}
        machines={[offlineMachine, onlineMachine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={onStartChat}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={onRemoveLocation}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={onRevokeInvitation}
        onRemoveMember={onRemoveMember}
      />,
    )

    // No duplicate "离线机 [离线机]"
    expect(screen.getByText('offline')).toBeTruthy()
    expect(screen.getAllByText('离线机')).toHaveLength(1)

    // Top 新建项目对话 chooses online machine's location instead of offline locations[0]
    fireEvent.click(screen.getByRole('button', { name: '新建项目对话' }))
    expect(onStartChat).toHaveBeenCalledWith({
      projectId: 'proj-1',
      machineId: 'm-on',
      cwd: '/srv/online-app',
    })

    // Dangerous operations use ConfirmDialog with independent error handling + Toast
    fireEvent.click(screen.getByRole('button', { name: '移除目录 /srv/offline' }))
    const locConfirm = screen.getByRole('dialog', { name: '移除执行目录？' })
    fireEvent.click(within(locConfirm).getByRole('button', { name: '确认移除' }))
    await within(locConfirm).findByText('移除失败')
    fireEvent.click(within(locConfirm).getByRole('button', { name: '确认移除' }))
    await waitFor(() => expect(onRemoveLocation).toHaveBeenCalledTimes(2))
    await screen.findByText('已移除执行目录')

    // Switch to 成员 tab for member/invitation actions
    fireEvent.click(screen.getByRole('tab', { name: '成员' }))

    // Expired invitation shows 已过期 and omits 撤销 button
    expect(screen.getByText(/已过期/)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^撤销/ })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '移出成员 Editor' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '移出项目成员？' })).getByRole('button', { name: '确认移出' }))
    await waitFor(() => expect(onRemoveMember).toHaveBeenCalledWith('proj-1', 'u-editor'))
    await screen.findByText('已移出项目成员')

    fireEvent.click(screen.getByRole('button', { name: '撤销邀请 active@example.com' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '撤销邀请链接？' })).getByRole('button', { name: '确认撤销' }))
    await waitFor(() => expect(onRevokeInvitation).toHaveBeenCalledWith('proj-1', 'inv-active'))
    await screen.findByText('已撤销邀请链接')

    // Switching project.id resets activeTab, invite modal & createdInvite (no cross-project leak)
    fireEvent.click(screen.getByRole('button', { name: '生成邀请链接' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '生成邀请链接' })).getByRole('button', { name: '创建邀请链接' }))
    await screen.findByDisplayValue('https://workspace.example/#invite=secret-proj-1')

    const projectTwo: Project = { ...project, id: 'proj-2', name: '第二个项目' }
    view.rerender(
      <ProjectView
        project={projectTwo}
        detail={{ project: projectTwo, members: detail.members, locations: [], invitations: [] }}
        detailLoading={false}
        detailError={null}
        machines={[offlineMachine, onlineMachine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={onStartChat}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={onRemoveLocation}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={onRevokeInvitation}
        onRemoveMember={onRemoveMember}
      />,
    )
    expect(screen.getByRole('tab', { name: '概览' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('dialog', { name: '生成邀请链接' })).toBeNull()
    expect(screen.queryByDisplayValue('https://workspace.example/#invite=secret-proj-1')).toBeNull()
  })

  it('debounces AcceptInviteModal preview, disables submit while loading, and supports CreateProjectModal', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const previewGate = deferred<{ project: { id: string; name: string }; role: 'editor'; email?: string; expiresAt: string }>()
    const onPreview = vi.fn().mockImplementation(() => previewGate.promise)
    const onAccept = vi.fn().mockResolvedValue(undefined)

    const view = render(
      <AcceptInviteModal
        initialToken={null}
        currentUserEmail="guest@example.com"
        onPreview={onPreview}
        onAccept={onAccept}
        close={vi.fn()}
      />,
    )

    fireEvent.change(screen.getByLabelText(/邀请链接或凭据/), { target: { value: 'tok-1' } })
    const submitBtn = screen.getByRole('button', { name: '确认加入项目' }) as HTMLButtonElement
    expect(submitBtn.disabled).toBe(true)
    expect(onPreview).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(260)
    })
    expect(onPreview).toHaveBeenCalledWith('tok-1')
    expect(submitBtn.disabled).toBe(true)

    await act(async () => {
      previewGate.resolve({
        project: { id: 'proj-9', name: '目标项目' },
        role: 'editor',
        email: 'guest@example.com',
        expiresAt: '2026-12-05T00:00:00Z',
      })
    })
    await screen.findByText('项目：目标项目')
    expect(document.querySelector('.invite-preview-box .lucide-ticket')).toBeTruthy()
    expect(document.querySelector('.invite-preview-box .lucide-monitor')).toBeNull()
    expect(submitBtn.disabled).toBe(false)

    // Changing input immediately clears stale preview
    fireEvent.change(screen.getByLabelText(/邀请链接或凭据/), { target: { value: 'tok-2' } })
    expect(screen.queryByText('项目：目标项目')).toBeNull()
    expect(submitBtn.disabled).toBe(true)

    view.unmount()

    const onCreate = vi.fn().mockResolvedValue(undefined)
    render(<CreateProjectModal close={vi.fn()} onCreate={onCreate} />)
    fireEvent.change(screen.getByLabelText(/项目名称/), { target: { value: '新项目 A' } })
    fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('新项目 A'))
  })
})

describe('HarnessesView explicit project sharing and inspect guards', () => {
  it('requires explicit sharing confirmation when machine owner continues native history into a project, while keeping personal resume direct and ACP limits honest', async () => {
    const onStartChat = vi.fn()
    const onInspect = vi.fn(async (_machineId: string, harnessId: string, input: { kind: string }) => {
      if (harnessId === 'acp-agent') {
        const res: InspectResult = {
          kind: input.kind as InspectResult['kind'],
          capabilities: { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false },
        }
        return res
      }
      const res: InspectResult = {
        kind: input.kind as InspectResult['kind'],
        capabilities: { models: true, skills: true, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true },
        nativeSessions: [{ id: 'native-thread-1', title: '私人排查线程', cwd: '/srv/repo' }],
      }
      return res
    })

    const view = render(
      <HarnessesView
        machines={[machine]}
        projects={[project]}
        projectDetails={{ 'proj-1': detail }}
        sessions={[]}
        currentUserId="u-owner"
        initialMachineId="m-1"
        initialHarnessId="codex"
        initialProjectId="proj-1"
        onLoadProject={vi.fn()}
        onInspect={onInspect}
        onStartChat={onStartChat}
      />,
    )

    const projectContinue = await screen.findByRole('button', { name: '在项目「核心仓库」中继续' })
    fireEvent.click(projectContinue)
    expect(onStartChat).not.toHaveBeenCalled()
    const modal = screen.getByRole('dialog', { name: '共享原生历史到项目' })
    expect(within(modal).getByText(/将在项目「核心仓库」中继续「私人排查线程」，历史将对项目成员可见/)).toBeTruthy()
    fireEvent.click(within(modal).getByRole('button', { name: '在项目「核心仓库」中继续' }))
    expect(onStartChat).toHaveBeenCalledWith({
      machineId: 'm-1',
      harnessId: 'codex',
      cwd: '/srv/repo',
      projectId: 'proj-1',
      resumeSessionId: 'native-thread-1',
      resumeTitle: '私人排查线程',
    })

    onStartChat.mockClear()
    view.rerender(
      <HarnessesView
        machines={[machine]}
        projects={[project]}
        projectDetails={{ 'proj-1': detail }}
        sessions={[]}
        currentUserId="u-owner"
        initialMachineId="m-1"
        initialHarnessId="codex"
        initialProjectId=""
        onLoadProject={vi.fn()}
        onInspect={onInspect}
        onStartChat={onStartChat}
      />,
    )
    const personalContinue = await screen.findByRole('button', { name: '继续此对话' })
    fireEvent.click(personalContinue)
    expect(screen.queryByRole('dialog', { name: '共享原生历史到项目' })).toBeNull()
    expect(onStartChat).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Claude ACP 能力与历史' }))
    await screen.findByText(/未通过公开协议提供原生会话列表枚举/)
  })

  it('keeps delayed inspect requests alive across machine heartbeat object-clone rerenders and preserves preview', async () => {
    const catalogGate = deferred<InspectResult>()
    const sessionsGate = deferred<InspectResult>()
    const signals: Array<AbortSignal | undefined> = []
    const onInspect = vi.fn((_machineId: string, _harnessId: string, input: { kind: string }, signal?: AbortSignal) => {
      signals.push(signal)
      if (input.kind === 'catalog') return catalogGate.promise
      if (input.kind === 'native_sessions') return sessionsGate.promise
      return Promise.resolve({
        kind: 'native_session',
        capabilities: { models: true, skills: true, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true },
        nativeSession: {
          id: 'native-keep',
          title: '待排查记录',
          cwd: '/srv/repo',
          messages: [{ role: 'user', text: '保持高亮与预览内容' }],
        },
      } satisfies InspectResult)
    })

    const cloneMachine = (lastSeen: string): Machine => ({
      ...machine,
      lastSeen,
      roots: [...machine.roots],
      harnesses: machine.harnesses.map((item) => ({ ...item, capabilities: { ...item.capabilities } })),
    })

    const view = render(
      <HarnessesView
        machines={[cloneMachine('2026-11-28T00:00:00Z')]}
        projects={[project]}
        projectDetails={{ 'proj-1': detail }}
        sessions={[]}
        currentUserId="u-owner"
        initialMachineId="m-1"
        initialHarnessId="codex"
        onLoadProject={vi.fn()}
        onInspect={onInspect}
        onStartChat={vi.fn()}
      />,
    )

    expect(onInspect).toHaveBeenCalledTimes(2)
    expect(signals.every((sig) => !sig?.aborted)).toBe(true)

    view.rerender(
      <HarnessesView
        machines={[cloneMachine('2026-11-28T00:00:03Z')]}
        projects={[project]}
        projectDetails={{ 'proj-1': detail }}
        sessions={[]}
        currentUserId="u-owner"
        initialMachineId="m-1"
        initialHarnessId="codex"
        onLoadProject={vi.fn()}
        onInspect={onInspect}
        onStartChat={vi.fn()}
      />,
    )

    expect(onInspect).toHaveBeenCalledTimes(2)
    expect(signals.every((sig) => !sig?.aborted)).toBe(true)

    await act(async () => {
      catalogGate.resolve({
        kind: 'catalog',
        capabilities: { models: true, skills: false, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true },
        models: [{ id: 'gpt-5', name: 'GPT-5', isDefault: true }],
      })
      sessionsGate.resolve({
        kind: 'native_sessions',
        capabilities: { models: true, skills: false, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true },
        nativeSessions: [{ id: 'native-keep', title: '待排查记录', cwd: '/srv/repo' }],
      })
    })

    await screen.findByRole('button', { name: '模型 GPT-5' })
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    await screen.findByText('保持高亮与预览内容')

    view.rerender(
      <HarnessesView
        machines={[cloneMachine('2026-11-28T00:00:06Z')]}
        projects={[project]}
        projectDetails={{ 'proj-1': detail }}
        sessions={[]}
        currentUserId="u-owner"
        initialMachineId="m-1"
        initialHarnessId="codex"
        onLoadProject={vi.fn()}
        onInspect={onInspect}
        onStartChat={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: '模型 GPT-5' })).toBeTruthy()
    expect(screen.getByText('保持高亮与预览内容')).toBeTruthy()
    expect(onInspect).toHaveBeenCalledTimes(3)
  })

  it('guards pagination and preview responses across out-of-order calls and scope changes, and retries genuine active errors', async () => {
    const baseCaps = { models: true, skills: false, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true }
    const moreGate = deferred<InspectResult>()
    const detailOneGate = deferred<InspectResult>()
    const detailTwoGate = deferred<InspectResult>()
    let failAcpCatalog = true
    let failRetryPreview = true
    let moreSignal: AbortSignal | undefined
    let detailOneSignal: AbortSignal | undefined

    const onInspect = vi.fn((_machineId: string, harnessId: string, input: { kind: string; cursor?: string; nativeSessionId?: string }, signal?: AbortSignal) => {
      if (harnessId === 'acp-agent') {
        if (input.kind === 'catalog' && failAcpCatalog) {
          failAcpCatalog = false
          return Promise.reject(new Error('节点查询超时'))
        }
        return Promise.resolve({
          kind: input.kind as InspectResult['kind'],
          capabilities: { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false },
        } satisfies InspectResult)
      }
      if (input.kind === 'catalog') {
        return Promise.resolve({ kind: 'catalog', capabilities: baseCaps } satisfies InspectResult)
      }
      if (input.kind === 'native_sessions') {
        if (input.cursor === 'c-2') {
          moreSignal = signal
          return moreGate.promise
        }
        return Promise.resolve({
          kind: 'native_sessions',
          capabilities: baseCaps,
          nativeSessions: [
            { id: 's-1', title: '线程一', cwd: '/srv/repo' },
            { id: 's-2', title: '线程二', cwd: '/srv/repo' },
          ],
          nextCursor: 'c-2',
        } satisfies InspectResult)
      }
      if (input.nativeSessionId === 's-1') {
        detailOneSignal = signal
        return detailOneGate.promise
      }
      if (failRetryPreview) {
        failRetryPreview = false
        return Promise.reject(new Error('详情临时超时'))
      }
      return detailTwoGate.promise
    })

    render(
      <HarnessesView
        machines={[machine]}
        projects={[project]}
        projectDetails={{ 'proj-1': detail }}
        sessions={[]}
        currentUserId="u-owner"
        initialMachineId="m-1"
        initialHarnessId="codex"
        onLoadProject={vi.fn()}
        onInspect={onInspect}
        onStartChat={vi.fn()}
      />,
    )

    await screen.findByText('线程一')
    const previewButtons = screen.getAllByRole('button', { name: '预览' })
    fireEvent.click(previewButtons[0])
    fireEvent.click(previewButtons[1])
    expect(detailOneSignal?.aborted).toBe(true)

    await screen.findByText('详情临时超时')
    fireEvent.click(screen.getByRole('button', { name: '重试预览' }))
    await act(async () => {
      detailTwoGate.resolve({
        kind: 'native_session',
        capabilities: baseCaps,
        nativeSession: { id: 's-2', title: '线程二', cwd: '/srv/repo', messages: [{ role: 'assistant', text: '最新线程二详情' }] },
      })
    })
    await screen.findByText('最新线程二详情')

    await act(async () => {
      detailOneGate.resolve({
        kind: 'native_session',
        capabilities: baseCaps,
        nativeSession: { id: 's-1', title: '线程一', cwd: '/srv/repo', messages: [{ role: 'assistant', text: '陈旧线程一响应' }] },
      })
    })
    expect(screen.getByText('最新线程二详情')).toBeTruthy()
    expect(screen.queryByText('陈旧线程一响应')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '加载更多记录' }))
    fireEvent.click(screen.getByRole('button', { name: 'Claude ACP 能力与历史' }))
    expect(moreSignal?.aborted).toBe(true)

    await act(async () => {
      moreGate.resolve({
        kind: 'native_sessions',
        capabilities: baseCaps,
        nativeSessions: [{ id: 's-stale', title: '旧范围分页记录', cwd: '/srv/repo' }],
      })
    })
    expect(screen.queryByText('旧范围分页记录')).toBeNull()
    await screen.findByText('节点查询超时')
    fireEvent.click(screen.getByRole('button', { name: '重试查询' }))
    await screen.findByText(/未通过公开协议提供原生会话列表枚举/)
  })
})

describe('M1 directory-grounded project creation and ProjectView', () => {
  it('browses online machine folders, auto-fills name & repoManifest, and pairs same-remote directories on other online machines', async () => {
    const secondMachine: Machine = {
      ...machine,
      id: 'm-2',
      name: 'Linux 算力机',
      os: 'linux',
      roots: ['/work'],
    }
    const onProbeWorkspace = vi.fn(async (machineId: string, input?: { cwd?: string }) => {
      if (machineId === 'm-1' && !input?.cwd) {
        return {
          roots: ['/srv'],
          currentCwd: '/srv',
          entries: [
            {
              name: 'ai_builder',
              path: '/srv/ai_builder',
              isGitRepo: true,
              gitBranch: 'main',
              gitRemoteUrl: 'https://github.com/org/ai_builder.git',
              gitRemoteFingerprint: 'github.com/org/ai_builder',
              dirtyCount: 4,
              hasAgentsMd: true,
            },
          ],
        }
      }
      if (machineId === 'm-1' && input?.cwd === '/srv/ai_builder') {
        return {
          roots: ['/srv'],
          currentCwd: '/srv/ai_builder',
          entries: [],
          workspace: {
            isGitRepo: true,
            gitBranch: 'main',
            gitRemoteUrl: 'https://github.com/org/ai_builder.git',
            gitRemoteFingerprint: 'github.com/org/ai_builder',
            dirtyCount: 4,
            subrepos: [{ relPath: 'repo/ai-builder-dashboard', gitBranch: 'main', gitRemoteUrl: 'https://github.com/org/dashboard.git', dirtyCount: 2 }],
          },
        }
      }
      return {
        roots: ['/work'],
        currentCwd: '/work',
        entries: [
          {
            name: 'ai_builder',
            path: '/work/ai_builder',
            isGitRepo: true,
            gitBranch: 'main',
            gitRemoteFingerprint: 'github.com/org/ai_builder',
          },
        ],
      }
    })
    const onCreate = vi.fn().mockResolvedValue(undefined)

    render(
      <CreateProjectModal
        close={vi.fn()}
        machines={[machine, secondMachine]}
        currentUserId="u-owner"
        onProbeWorkspace={onProbeWorkspace}
        onCreate={onCreate}
      />,
    )

    const folderOption = await screen.findByRole('option', { name: /ai_builder/ })
    expect(folderOption.textContent).toContain('main')
    expect(folderOption.textContent).toContain('4 改动')
    fireEvent.click(folderOption)

    await waitFor(() => expect((screen.getByLabelText(/项目名称/) as HTMLInputElement).value).toBe('ai_builder'))
    const pairCheckbox = await screen.findByRole('checkbox', { name: /Linux 算力机/ })
    fireEvent.click(pairCheckbox)

    fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('ai_builder', {
      repoManifest: {
        primaryRemoteUrl: 'https://github.com/org/ai_builder.git',
        defaultBranch: 'main',
        subrepos: [{ relPath: 'repo/ai-builder-dashboard', remoteUrl: 'https://github.com/org/dashboard.git', defaultBranch: 'main' }],
      },
      initialLocations: [
        { machineId: 'm-1', cwd: '/srv/ai_builder', mode: 'attached', gitRemoteFingerprint: 'github.com/org/ai_builder' },
        { machineId: 'm-2', cwd: '/work/ai_builder', mode: 'attached', gitRemoteFingerprint: 'github.com/org/ai_builder' },
      ],
    }))
  })

  it('displays live workspace status, surfaces matching local native sessions, saves project defaults, and prefers capable machines', async () => {
    const relayMachine: Machine = { ...machine, id: 'm-relay', name: '跳板节点', harnesses: [] }
    const capableMachine: Machine = { ...machine, id: 'm-1', name: '主力开发机' }
    const multiDetail: ProjectDetail = {
      ...detail,
      locations: [
        { id: 'loc-relay', projectId: 'proj-1', machineId: 'm-relay', cwd: '/srv/relay', createdAt: '2026-12-01T00:00:00Z' },
        { id: 'loc-1', projectId: 'proj-1', machineId: 'm-1', cwd: '/srv/repo', name: '主仓', createdAt: '2026-12-01T00:00:00Z' },
      ],
    }
    const onProbeWorkspace = vi.fn(async (machineId: string) => ({
      roots: ['/srv'],
      entries: [],
      workspace: machineId === 'm-1' ? {
        isGitRepo: true,
        gitBranch: 'feat/m1',
        dirtyCount: 3,
        subrepos: [{ relPath: 'repo/dashboard', gitBranch: 'main', dirtyCount: 1 }],
        worktrees: [{ path: '/srv/repo-wt', branch: 'wt-1' }],
        localFiles: {
          instructionFiles: ['AGENTS.md'],
          skills: [{ name: 'ai-builder', path: '.agents/skills/ai-builder/SKILL.md' }],
        },
      } : undefined,
    }))
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)
    const onStartChat = vi.fn()

    render(
      <ProjectView
        project={project}
        detail={multiDetail}
        detailLoading={false}
        detailError={null}
        machines={[relayMachine, capableMachine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={onStartChat}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onProbeWorkspace={onProbeWorkspace}
        onUpdateProject={onUpdateProject}
      />,
    )

    // Live workspace metadata chips render (without duplicate per-subrepo pills)
    await screen.findByText('feat/m1')
    expect(screen.getByText('3 项未提交')).toBeTruthy()
    expect(screen.getByText('1 个子仓')).toBeTruthy()
    expect(screen.queryByText(/repo\/dashboard/)).toBeNull()
    expect(screen.getByText('1 个 Worktree')).toBeTruthy()
    expect(screen.getByText('AGENTS.md')).toBeTruthy()
    expect(screen.getByText('ai-builder')).toBeTruthy()

    // Top 新建项目对话 skips agent-less relayMachine[0] and selects capableMachine
    fireEvent.click(screen.getByRole('button', { name: '新建项目对话' }))
    expect(onStartChat).toHaveBeenCalledWith({
      projectId: 'proj-1',
      machineId: 'm-1',
      cwd: '/srv/repo',
    })

    // Switch to 执行与设备 tab and save project defaults via updateProject
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    fireEvent.change(screen.getByLabelText(/默认模型/), { target: { value: 'gpt-5-codex' } })
    fireEvent.click(screen.getByRole('button', { name: '保存默认设置' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      defaultMachineId: '',
      defaultHarnessId: '',
      defaultModelId: 'gpt-5-codex',
    }))
  })
})

describe('M3 managed node repositories, sync status, diff modal, and git credential binding', () => {
  it('creates a managed location without manual cwd, triggers sync and location diff, and binds a git credential', async () => {
    const onAddLocation = vi.fn().mockResolvedValue(undefined)
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)
    const onSyncLocation = vi.fn().mockResolvedValue(undefined)
    const onInspectLocationDiff = vi.fn().mockResolvedValue({
      cwd: '/srv/.aib-workspaces/projects/proj-1',
      isGitRepo: true,
      branch: 'main',
      worktree: false,
      files: [{ path: 'README.md', status: 'M', additions: 3, deletions: 1 }],
      diff: 'diff --git a/README.md b/README.md\n@@ -1 +1,3 @@\n-old\n+new\n',
      truncated: false,
    })

    const managedDetail: ProjectDetail = {
      ...detail,
      locations: [
        {
          id: 'loc-managed-1',
          projectId: 'proj-1',
          machineId: 'm-1',
          cwd: '/srv/.aib-workspaces/projects/proj-1',
          name: '算力节点托管仓',
          mode: 'managed',
          syncStatus: 'ready',
          lastSyncedAt: '2026-12-01T12:00:00Z',
          createdAt: '2026-12-01T11:00:00Z',
        },
        {
          id: 'loc-managed-fail',
          projectId: 'proj-1',
          machineId: 'm-1',
          cwd: '/srv/.aib-workspaces/projects/proj-1-b',
          name: '失败托管仓',
          mode: 'managed',
          syncStatus: 'failed',
          syncError: 'authentication failed for private repo',
          createdAt: '2026-12-01T11:05:00Z',
        },
      ],
    }

    render(
      <ProjectView
        project={project}
        detail={managedDetail}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={onAddLocation}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={onUpdateProject}
        credentials={[
          { id: 'cred-ssh', name: 'GitHub Deploy Key', type: 'ssh_key', hasSecret: true, version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
          { id: 'cred-kube', name: 'Kubeconfig Only', type: 'kubeconfig', hasSecret: true, version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
        ]}
        onSyncLocation={onSyncLocation}
        onInspectLocationDiff={onInspectLocationDiff}
      />,
    )

    // Managed badges and sync status indicators render cleanly
    expect(screen.getAllByText('托管主目录')).toHaveLength(2)
    expect(screen.getByText('已就绪')).toBeTruthy()
    expect(screen.getByText('同步失败')).toBeTruthy()
    expect(screen.getByText('authentication failed for private repo')).toBeTruthy()

    // Trigger 1-click sync on managed location
    const syncButtons = screen.getAllByRole('button', { name: '同步仓库' })
    fireEvent.click(syncButtons[0])
    await waitFor(() => expect(onSyncLocation).toHaveBeenCalledWith('proj-1', 'loc-managed-1'))

    // Open location diff modal
    const diffButtons = screen.getAllByRole('button', { name: '查看变更' })
    fireEvent.click(diffButtons[0])
    await screen.findByText('README.md')
    expect(onInspectLocationDiff).toHaveBeenCalledWith('proj-1', 'loc-managed-1', expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('button', { name: '关闭窗口' }))

    // Add managed location without manual cwd typing (enters primary Git Remote URL inline)
    fireEvent.click(screen.getByRole('button', { name: '绑定执行目录' }))
    const bindDialog = screen.getByRole('dialog', { name: '绑定执行目录' })
    fireEvent.click(within(bindDialog).getByRole('button', { name: '节点托管仓库' }))
    expect(within(bindDialog).queryByLabelText(/^目录路径/)).toBeNull()
    expect(within(bindDialog).getByText(/免填目录路径/)).toBeTruthy()

    fireEvent.change(within(bindDialog).getByLabelText(/^Git 仓库地址/), { target: { value: 'https://github.com/org/ai_builder.git' } })
    fireEvent.change(within(bindDialog).getByLabelText(/^默认分支/), { target: { value: 'main' } })
    fireEvent.change(within(bindDialog).getByLabelText(/^位置名称/), { target: { value: '集群节点' } })
    fireEvent.click(within(bindDialog).getByRole('button', { name: '绑定托管仓库' }))

    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      repoManifest: { primaryRemoteUrl: 'https://github.com/org/ai_builder.git', defaultBranch: 'main' },
    }))
    await waitFor(() => expect(onAddLocation).toHaveBeenCalledWith('proj-1', {
      machineId: 'm-1',
      mode: 'managed',
      name: '集群节点',
    }))

    // Bind Git credential in ProjectView settings (filters out kubeconfig)
    onUpdateProject.mockClear()
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    fireEvent.click(screen.getByRole('button', { name: /^Git 凭据/ }))
    expect(screen.queryByRole('option', { name: /Kubeconfig Only/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /GitHub Deploy Key/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存默认设置' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      defaultMachineId: '',
      defaultHarnessId: '',
      defaultModelId: '',
      gitCredentialId: 'cred-ssh',
    }))
  })

  it('recognizes subrepos-only repoManifest without demanding primaryRemoteUrl and auto-refreshes syncing managed locations', async () => {
    const onAddLocation = vi.fn().mockResolvedValue(undefined)
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)
    const onRefresh = vi.fn()

    const subreposOnlyProject: Project = {
      ...project,
      repoManifest: {
        subrepos: [
          { relPath: 'repo/ai-builder-controller', remoteUrl: 'https://github.com/org/controller.git', defaultBranch: 'main' },
          { relPath: 'repo/ai-builder-dashboard', remoteUrl: 'https://github.com/org/dashboard.git', defaultBranch: 'main' },
        ],
      },
    }
    const syncingDetail: ProjectDetail = {
      ...detail,
      project: subreposOnlyProject,
      locations: [
        {
          id: 'loc-syncing',
          projectId: 'proj-1',
          machineId: 'm-1',
          cwd: '/srv/.aib-workspaces/projects/proj-1',
          name: '多仓算力节点',
          mode: 'managed',
          syncStatus: 'syncing',
          createdAt: '2026-12-01T11:00:00Z',
        },
      ],
    }

    vi.useFakeTimers()
    try {
      const view = render(
        <ProjectView
          project={subreposOnlyProject}
          detail={syncingDetail}
          detailLoading={false}
          detailError={null}
          machines={[machine]}
          sessions={[]}
          currentUserId="u-owner"
          origin="https://workspace.example"
          onRefresh={onRefresh}
          onStartChat={vi.fn()}
          onOpenSession={vi.fn()}
          onOpenHarnesses={vi.fn()}
          onAddLocation={onAddLocation}
          onRemoveLocation={vi.fn()}
          onCreateInvitation={vi.fn()}
          onRevokeInvitation={vi.fn()}
          onRemoveMember={vi.fn()}
          onUpdateProject={onUpdateProject}
        />,
      )

      // Auto-polls onRefresh while syncStatus === 'syncing'
      expect(onRefresh).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(2500) })
      expect(onRefresh).toHaveBeenCalledTimes(1)
      act(() => { vi.advanceTimersByTime(2500) })
      expect(onRefresh).toHaveBeenCalledTimes(2)

      // Stops polling once no location is syncing
      const readyDetail: ProjectDetail = {
        ...syncingDetail,
        locations: [{ ...syncingDetail.locations[0], syncStatus: 'ready' }],
      }
      view.rerender(
        <ProjectView
          project={subreposOnlyProject}
          detail={readyDetail}
          detailLoading={false}
          detailError={null}
          machines={[machine]}
          sessions={[]}
          currentUserId="u-owner"
          origin="https://workspace.example"
          onRefresh={onRefresh}
          onStartChat={vi.fn()}
          onOpenSession={vi.fn()}
          onOpenHarnesses={vi.fn()}
          onAddLocation={onAddLocation}
          onRemoveLocation={vi.fn()}
          onCreateInvitation={vi.fn()}
          onRevokeInvitation={vi.fn()}
          onRemoveMember={vi.fn()}
          onUpdateProject={onUpdateProject}
        />,
      )
      act(() => { vi.advanceTimersByTime(6000) })
      expect(onRefresh).toHaveBeenCalledTimes(2)

      // Managed modal recognizes subrepos-only manifest without demanding a primaryRemoteUrl
      fireEvent.click(screen.getByRole('button', { name: '绑定执行目录' }))
      const bindDialog = screen.getByRole('dialog', { name: '绑定执行目录' })
      fireEvent.click(within(bindDialog).getByRole('button', { name: '节点托管仓库' }))
      expect(within(bindDialog).getByText('多子仓工作区')).toBeTruthy()
      expect(within(bindDialog).getByText('2 个子仓')).toBeTruthy()
      expect(within(bindDialog).queryByLabelText(/^Git 仓库地址/)).toBeNull()

      const submitBtn = within(bindDialog).getByRole('button', { name: '绑定托管仓库' }) as HTMLButtonElement
      expect(submitBtn.disabled).toBe(false)
      fireEvent.click(submitBtn)
      await Promise.resolve()
      expect(onUpdateProject).not.toHaveBeenCalled()
      expect(onAddLocation).toHaveBeenCalledWith('proj-1', {
        machineId: 'm-1',
        mode: 'managed',
      })
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('M4 ProjectView bound devices management and owner-only credential guards', () => {
  const sampleDevices = [
    {
      id: 'dev-ssh-1',
      name: 'prod-bastion',
      type: 'ssh' as const,
      endpoint: 'ssh://10.0.0.12:22',
      version: 1,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'dev-k8s-1',
      name: 'staging-k8s',
      type: 'kubernetes' as const,
      endpoint: 'https://k8s.staging.internal:6443',
      namespace: 'payments',
      version: 1,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'dev-http-1',
      name: 'internal-webhook',
      type: 'http' as const,
      endpoint: 'https://hooks.internal.local',
      version: 1,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ]

  it('allows owner to bind devices, switch permission modes, and unbind devices via updateProject', async () => {
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)
    const boundDetail: ProjectDetail = {
      ...detail,
      boundDevices: [
        { deviceId: 'dev-ssh-1', mode: 'ask', addedAt: '2026-12-01T00:00:00Z' },
      ],
    }

    render(
      <ProjectView
        project={project}
        detail={boundDetail}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={onUpdateProject}
        devices={sampleDevices}
      />,
    )

    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    const deviceSection = screen.getByRole('region', { name: '交给 Agent 使用的机器' })
    expect(within(deviceSection).getByText('prod-bastion')).toBeTruthy()
    expect(within(deviceSection).getByText('ssh://10.0.0.12:22')).toBeTruthy()

    // Bind an unbound HTTP device with recommended default ask mode (then switch to read_only)
    fireEvent.click(within(deviceSection).getByRole('button', { name: '绑定设备' }))
    const bindDialog = screen.getByRole('dialog', { name: '绑定设备' })
    fireEvent.click(within(bindDialog).getByRole('button', { name: /^选择远程设备/ }))
    expect(screen.queryByRole('option', { name: /prod-bastion/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /internal-webhook/ }))
    // Default permission mode is ask
    expect(within(bindDialog).getByRole('button', { name: /默认权限档位.*需确认/ })).toBeTruthy()
    fireEvent.click(within(bindDialog).getByRole('button', { name: /^默认权限档位/ }))
    fireEvent.click(screen.getByRole('option', { name: /^只读/ }))
    fireEvent.click(within(bindDialog).getByRole('button', { name: '确认绑定' }))

    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      boundDevices: [
        { deviceId: 'dev-ssh-1', mode: 'ask' },
        { deviceId: 'dev-http-1', mode: 'read_only' },
      ],
    }))

    // Switch mode of existing bound device inline
    onUpdateProject.mockClear()
    fireEvent.click(within(deviceSection).getByRole('button', { name: /设备 prod-bastion 权限档位/ }))
    fireEvent.click(screen.getByRole('option', { name: /允许执行/ }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      boundDevices: [{ deviceId: 'dev-ssh-1', mode: 'allow' }],
    }))

    // Remove bound device via ConfirmDialog
    onUpdateProject.mockClear()
    fireEvent.click(within(deviceSection).getByRole('button', { name: '移除设备 prod-bastion' }))
    const confirmDialog = screen.getByRole('dialog', { name: '解绑远程设备？' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认解绑' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      boundDevices: [],
    }))
  })

  it('enforces owner-only guards for bound devices, gitCredentialId, and repoManifest when gitCredentialId is set', async () => {
    const editorProject: Project = {
      ...project,
      myRole: 'editor',
      gitCredentialId: 'cred-owner-ssh',
    }
    const editorDetail: ProjectDetail = {
      ...detail,
      project: editorProject,
      boundDevices: [
        { deviceId: 'dev-k8s-1', mode: 'ask', name: 'staging-k8s', type: 'kubernetes', endpoint: 'https://k8s.staging.internal:6443', namespace: 'payments' },
      ],
    }
    const editorMachine: Machine = { ...machine, ownerId: 'u-editor' }

    render(
      <ProjectView
        project={editorProject}
        detail={editorDetail}
        detailLoading={false}
        detailError={null}
        machines={[editorMachine]}
        sessions={[]}
        currentUserId="u-editor"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={vi.fn()}
        credentials={[{ id: 'cred-owner-ssh', name: 'Owner SSH', type: 'ssh_key', hasSecret: true, version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }]}
        devices={sampleDevices}
      />,
    )

    // Editor sees read-only bound device badges & modes without bind/edit/remove controls
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    const deviceSection = screen.getByRole('region', { name: '交给 Agent 使用的机器' })
    expect(within(deviceSection).getByText('staging-k8s')).toBeTruthy()
    expect(within(deviceSection).getByText('需确认')).toBeTruthy()
    expect(within(deviceSection).queryByRole('button', { name: '绑定设备' })).toBeNull()
    expect(within(deviceSection).queryByRole('button', { name: /移除设备/ })).toBeNull()
    expect(within(deviceSection).queryByRole('button', { name: /权限档位/ })).toBeNull()

    // Editor cannot see or edit Git 凭据 field or bind locations (only owner/admin can manage)
    expect(screen.queryByRole('button', { name: /^Git 凭据/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '概览' }))
    expect(screen.queryByRole('button', { name: '绑定执行目录' })).toBeNull()

    // Admin can open managed bind modal, but still cannot override repoManifest when owner bound gitCredentialId
    const adminProject: Project = { ...editorProject, myRole: 'admin' }
    render(
      <ProjectView
        project={adminProject}
        detail={{ ...editorDetail, project: adminProject }}
        detailLoading={false}
        detailError={null}
        machines={[editorMachine]}
        sessions={[]}
        currentUserId="u-editor"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={vi.fn()}
        credentials={[{ id: 'cred-owner-ssh', name: 'Owner SSH', type: 'ssh_key', hasSecret: true, version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }]}
        devices={sampleDevices}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '绑定执行目录' }))
    const bindDialog = screen.getByRole('dialog', { name: '绑定执行目录' })
    fireEvent.click(within(bindDialog).getByRole('button', { name: '节点托管仓库' }))
    expect(within(bindDialog).getByText(/已绑定项目所有者的 Git 凭据，仅项目所有者可配置仓库清单/)).toBeTruthy()
    expect(within(bindDialog).queryByLabelText(/^Git 仓库地址/)).toBeNull()
    expect((within(bindDialog).getByRole('button', { name: '绑定托管仓库' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Repository-first project configuration and zero-location creation', () => {
  it('imports probed subrepos in 1 click, configures primary + subrepo manifest in 代码仓库 modal, and creates a zero-location repo project', async () => {
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)
    const onProbeWorkspace = vi.fn().mockResolvedValue({
      roots: ['/srv'],
      entries: [],
      workspace: {
        isGitRepo: false,
        subrepos: [
          {
            relPath: 'ai-builder-controller',
            gitRemoteUrl: 'https://github.com/org/ai-builder-controller.git',
            gitBranch: 'main',
            dirtyCount: 2,
          },
          {
            relPath: 'ai-builder-dashboard',
            gitRemoteUrl: 'https://github.com/org/ai-builder-dashboard.git',
            gitBranch: 'main',
            dirtyCount: 4,
          },
        ],
      },
    })

    const view = render(
      <ProjectView
        project={project}
        detail={detail}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onProbeWorkspace={onProbeWorkspace}
        onUpdateProject={onUpdateProject}
      />,
    )

    const repoSection = screen.getByRole('region', { name: '代码仓库' })
    await within(repoSection).findByText('已识别本地 Git 仓库')
    expect(within(repoSection).getByText('2 个子仓')).toBeTruthy()

    // Aggregated dirty count across subrepos renders on attached non-Git parent directory
    const locSection = screen.getByRole('region', { name: '执行目录绑定' })
    expect(within(locSection).getByText('6 项未提交')).toBeTruthy()

    // 1-click import saves probed subrepo manifest to project
    fireEvent.click(within(repoSection).getByRole('button', { name: '一键导入为项目仓库' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      repoManifest: {
        subrepos: [
          { relPath: 'ai-builder-controller', remoteUrl: 'https://github.com/org/ai-builder-controller.git', defaultBranch: 'main' },
          { relPath: 'ai-builder-dashboard', remoteUrl: 'https://github.com/org/ai-builder-dashboard.git', defaultBranch: 'main' },
        ],
      },
    }))

    // Configure primary + subrepo manifest via 代码仓库 modal
    onUpdateProject.mockClear()
    fireEvent.click(within(repoSection).getByRole('button', { name: '配置代码仓库' }))
    const repoDialog = screen.getByRole('dialog', { name: '配置代码仓库' })
    expect(repoDialog.querySelector('.form-description')).toBeNull()
    expect(within(repoDialog).getByText('暂无子仓库，单仓库项目无需添加。')).toBeTruthy()
    fireEvent.change(within(repoDialog).getByLabelText(/^主仓库地址/), {
      target: { value: 'https://github.com/org/workspace-root.git' },
    })
    fireEvent.change(within(repoDialog).getByLabelText(/^默认分支/), {
      target: { value: 'main' },
    })
    fireEvent.click(within(repoDialog).getByRole('button', { name: '添加子仓库' }))
    expect(repoDialog.querySelector('.repo-subrepo-table')).toBeTruthy()
    expect(repoDialog.querySelector('.repo-subrepo-row')).toBeTruthy()
    expect(repoDialog.querySelector('.flat-row')).toBeNull()
    fireEvent.change(within(repoDialog).getByLabelText('子仓库 1 相对路径'), {
      target: { value: '/repo/node/' },
    })
    fireEvent.change(within(repoDialog).getByLabelText('子仓库 1 Git 地址'), {
      target: { value: 'https://github.com/org/ai-builder-node.git' },
    })
    fireEvent.change(within(repoDialog).getByLabelText('子仓库 1 默认分支'), {
      target: { value: 'develop' },
    })
    fireEvent.click(within(repoDialog).getByRole('button', { name: '保存仓库配置' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      repoManifest: {
        primaryRemoteUrl: 'https://github.com/org/workspace-root.git',
        defaultBranch: 'main',
        subrepos: [
          { relPath: 'repo/node', remoteUrl: 'https://github.com/org/ai-builder-node.git', defaultBranch: 'develop' },
        ],
      },
    }))
    view.unmount()

    // CreateProjectModal supports creating a repo-only project without selecting any machine folder
    const onCreate = vi.fn().mockResolvedValue(undefined)
    render(
      <CreateProjectModal
        machines={[machine]}
        currentUserId="u-owner"
        onCreate={onCreate}
        close={vi.fn()}
      />,
    )
    const createDialog = screen.getByRole('dialog', { name: '新建项目' })
    expect(createDialog.querySelector('.form-description')).toBeNull()
    fireEvent.change(within(createDialog).getByPlaceholderText(/https:\/\/github\.com\/org\/repo\.git/), {
      target: { value: 'https://github.com/org/zero-bind.git' },
    })
    expect((within(createDialog).getByLabelText(/^项目名称/) as HTMLInputElement).value).toBe('zero-bind')
    fireEvent.change(within(createDialog).getByPlaceholderText('例如 main'), {
      target: { value: 'main' },
    })
    fireEvent.click(within(createDialog).getByRole('button', { name: '创建项目' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('zero-bind', {
      repoManifest: {
        primaryRemoteUrl: 'https://github.com/org/zero-bind.git',
        defaultBranch: 'main',
      },
    }))
  })

  it('uses three focused ProjectView tabs, supports memory library jump/bind/create/unbind, and omits sessions or verbose slogans', async () => {
    const onOpenMemoryScope = vi.fn()
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)
    const onCreateMemoryLibrary = vi.fn().mockResolvedValue({
      id: 'lib-new',
      ownerId: 'u-owner',
      name: '运维手册',
      description: '线上排障',
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
    })
    const projectWithLibs: Project = {
      ...project,
      memoryLibraryIds: ['lib-1'],
    }
    const detailWithLibs: ProjectDetail = {
      ...detail,
      project: projectWithLibs,
      memoryLibraries: [
        {
          scope: 'project',
          projectId: 'proj-1',
          name: '核心仓库',
          role: 'owner',
          canWrite: true,
          canDelete: true,
          activeCount: 5,
          archivedCount: 0,
        },
        {
          scope: 'library',
          libraryId: 'lib-1',
          name: '后端架构规范',
          description: '跨仓库共享约定',
          role: 'owner',
          canWrite: true,
          canDelete: true,
          activeCount: 3,
          archivedCount: 0,
        },
      ],
    }
    const availableLibraries = [
      {
        scope: 'library' as const,
        libraryId: 'lib-1',
        name: '后端架构规范',
        description: '跨仓库共享约定',
        role: 'owner' as const,
        canWrite: true,
        canDelete: true,
        activeCount: 3,
        archivedCount: 0,
      },
      {
        scope: 'library' as const,
        libraryId: 'lib-2',
        name: '前端设计系统',
        role: 'owner' as const,
        canWrite: true,
        canDelete: true,
        activeCount: 2,
        archivedCount: 0,
      },
    ]

    const view = render(
      <ProjectView
        project={projectWithLibs}
        detail={detailWithLibs}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[{
          id: 's-proj-1',
          projectId: 'proj-1',
          machineId: 'm-1',
          harnessId: 'codex',
          cwd: '/srv/repo',
          title: '不应出现在项目页的对话',
          status: 'idle',
          capabilities,
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        }]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={onUpdateProject}
        availableMemoryLibraries={availableLibraries}
        onCreateMemoryLibrary={onCreateMemoryLibrary}
        onOpenMemoryScope={onOpenMemoryScope}
      />,
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['概览', '执行与设备', '成员'])
    const [overviewTab, settingsTab, membersTab] = tabs

    expect(overviewTab.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('.project-pane-subtitle')).toBeNull()
    expect(screen.queryByText('不应出现在项目页的对话')).toBeNull()
    expect(screen.queryByRole('region', { name: '项目对话' })).toBeNull()
    expect(screen.queryByRole('region', { name: '本地原生会话' })).toBeNull()

    // Overview has 3 clean sections: 代码仓库, 执行目录绑定, 关联记忆库
    const repoSection = screen.getByRole('region', { name: '代码仓库' })
    expect(screen.getByRole('region', { name: '执行目录绑定' })).toBeTruthy()
    const memSection = screen.getByRole('region', { name: '关联记忆库' })

    // Design System v2: no decorative ? FieldHelpTooltip buttons on section headers
    expect(within(repoSection).queryByRole('button', { name: '查看说明' })).toBeNull()

    // Click default project memory library -> jumps to MemoryWorkspace project scope
    fireEvent.click(within(memSection).getByRole('button', { name: /核心仓库.*默认/ }))
    expect(onOpenMemoryScope).toHaveBeenCalledWith({ scope: 'project', projectId: 'proj-1' })

    // Click extra bound independent memory library -> jumps to MemoryWorkspace library scope
    fireEvent.click(within(memSection).getByRole('button', { name: /后端架构规范.*额外绑定/ }))
    expect(onOpenMemoryScope).toHaveBeenCalledWith({ scope: 'library', libraryId: 'lib-1' })

    const grant = within(memSection).getByLabelText('允许项目写入 后端架构规范') as HTMLInputElement
    expect(grant.checked).toBe(false)
    fireEvent.click(grant)
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', { memoryLibraryWriteIds: ['lib-1'] }))
    onUpdateProject.mockClear()

    // Bind an existing unbound independent memory library
    fireEvent.click(within(memSection).getByRole('button', { name: '绑定记忆库' }))
    const bindMemDialog = screen.getByRole('dialog', { name: '绑定记忆库' })
    fireEvent.click(within(bindMemDialog).getByRole('button', { name: '确认绑定' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      memoryLibraryIds: ['lib-1', 'lib-2'],
    }))

    // Create and immediately bind a new independent memory library
    onUpdateProject.mockClear()
    fireEvent.click(within(memSection).getByRole('button', { name: '绑定记忆库' }))
    const createBindDialog = screen.getByRole('dialog', { name: '绑定记忆库' })
    fireEvent.click(within(createBindDialog).getByRole('button', { name: '新建并绑定', pressed: false }))
    fireEvent.change(within(createBindDialog).getByLabelText(/^记忆库名称/), { target: { value: '运维手册' } })
    fireEvent.change(within(createBindDialog).getByLabelText(/^说明/), { target: { value: '线上排障' } })
    fireEvent.click(within(createBindDialog).getByLabelText('允许项目编辑者和会话写入'))
    fireEvent.click(createBindDialog.querySelector('button[type="submit"]') as HTMLButtonElement)
    await waitFor(() => expect(onCreateMemoryLibrary).toHaveBeenCalledWith({ name: '运维手册', description: '线上排障' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      memoryLibraryIds: ['lib-1', 'lib-new'],
      memoryLibraryWriteIds: ['lib-new'],
    }))

    // Unbind an extra bound memory library
    onUpdateProject.mockClear()
    fireEvent.click(within(memSection).getByRole('button', { name: '解绑记忆库 后端架构规范' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-1', {
      memoryLibraryIds: [],
      memoryLibraryWriteIds: [],
    }))

    // Keyboard navigation across the 3 tabs
    fireEvent.keyDown(overviewTab, { key: 'ArrowRight' })
    expect(settingsTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('region', { name: '执行 Agent 的机器' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '交给 Agent 使用的机器' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '默认执行环境' })).toBeTruthy()

    fireEvent.keyDown(settingsTab, { key: 'End' })
    expect(membersTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('region', { name: '项目成员' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '项目邀请' })).toBeTruthy()

    fireEvent.keyDown(membersTab, { key: 'Home' })
    expect(overviewTab.getAttribute('aria-selected')).toBe('true')

    // Explicit project description renders cleanly on 概览
    view.rerender(
      <ProjectView
        project={{ ...project, description: '核心控制面与工作台前端仓库' }}
        detail={detail}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
      />,
    )
    expect(screen.getByText('核心控制面与工作台前端仓库')).toBeTruthy()
  })

  it('saves defaultAutoApprove toggle in ProjectView 执行与设备 settings tab', async () => {
    const project: Project = {
      id: 'proj-auto-1',
      name: '默认跳过审批项目',
      ownerId: 'u-owner',
      createdAt: '2026-11-28T00:00:00Z',
      updatedAt: '2026-11-28T00:00:00Z',
      myRole: 'owner',
    }
    const detail: ProjectDetail = { project, members: [], locations: [] }
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)

    render(
      <ProjectView
        project={project}
        detail={detail}
        detailLoading={false}
        detailError={null}
        machines={[]}
        sessions={[]}
        currentUserId="u-owner"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={onUpdateProject}
      />,
    )

    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    const switchInput = screen.getByRole('switch', { name: '默认跳过审批' }) as HTMLInputElement
    const approvalHint = document.getElementById(switchInput.getAttribute('aria-describedby') ?? '')?.textContent
    expect(approvalHint).toContain('继承此设置的子会话')
    expect(approvalHint).toContain('任意桌面应用')
    expect(switchInput.checked).toBe(false)
    fireEvent.click(switchInput)
    expect(switchInput.checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '保存默认设置' }))
    await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('proj-auto-1', {
      defaultMachineId: '',
      defaultHarnessId: '',
      defaultModelId: '',
      defaultAutoApprove: true,
    }))
  })
})

describe('Project 3-tier roles, multi-use invitations, member self-leave, and dual machine categories', () => {
  it('exports accurate 3-tier role labels and permission helpers', () => {
    expect(roleLabels).toEqual({
      owner: '创建者',
      admin: '可管理',
      editor: '可新建',
      viewer: '可查看',
    })
    expect(canManageProject('owner')).toBe(true)
    expect(canManageProject('admin')).toBe(true)
    expect(canManageProject('editor')).toBe(false)
    expect(canManageProject('viewer')).toBe(false)
    expect(canCreateProjectSession('owner')).toBe(true)
    expect(canCreateProjectSession('admin')).toBe(true)
    expect(canCreateProjectSession('editor')).toBe(true)
    expect(canCreateProjectSession('viewer')).toBe(false)
  })

  it('supports permanent multi-use invitations, inline member role changes, active link copy, and admin dual machine bindings', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const adminProject: Project = { ...project, myRole: 'admin' }
    const adminMachine: Machine = { ...machine, id: 'm-admin', ownerId: 'u-admin', name: '管理员机器' }
    const ownerMachine: Machine = { ...machine, id: 'm-owner', ownerId: 'u-owner', name: '创建者机器' }
    const adminDetail: ProjectDetail = {
      project: adminProject,
      members: [
        { user: { id: 'u-owner', name: 'Owner', email: 'owner@example.com' }, role: 'owner', joinedAt: '2026-11-28T00:00:00Z' },
        { user: { id: 'u-admin', name: 'Admin', email: 'admin@example.com' }, role: 'admin', joinedAt: '2026-11-29T00:00:00Z' },
        { user: { id: 'u-editor', name: 'Editor', email: 'editor@example.com' }, role: 'editor', joinedAt: '2026-11-30T00:00:00Z' },
      ],
      locations: [
        { id: 'loc-owner', projectId: 'proj-1', machineId: 'm-owner', machineName: '创建者机器', machineOwnerId: 'u-owner', machineOwnerName: 'Owner', cwd: '/srv/owner', mode: 'attached', createdAt: '2026-11-28T00:00:00Z' },
      ],
      boundDevices: [
        { deviceId: 'dev-owner', ownerId: 'u-owner', ownerName: 'Owner', name: 'prod-db', type: 'ssh', endpoint: 'ssh://10.0.1.5:22', mode: 'read_only' },
      ],
      invitations: [
        {
          id: 'inv-perm',
          projectId: 'proj-1',
          role: 'admin',
          createdAt: '2026-12-01T00:00:00Z',
          permanent: true,
          unlimitedUses: true,
          usedCount: 3,
          inviteToken: 'invite_reusable_token_123456789012',
        },
      ],
    }

    const onCreateInvitation = vi.fn().mockResolvedValue({
      invitation: {
        id: 'inv-created',
        projectId: 'proj-1',
        role: 'admin',
        createdAt: '2026-12-03T00:00:00Z',
        permanent: true,
        unlimitedUses: true,
        usedCount: 0,
      },
      inviteToken: 'invite_perm_unlimited_123456789012',
    })
    const onUpdateMemberRole = vi.fn().mockResolvedValue(undefined)
    const onLeaveProject = vi.fn().mockResolvedValue(undefined)
    const onBindDevice = vi.fn().mockResolvedValue(undefined)
    const onRemoveBoundDevice = vi.fn().mockResolvedValue(undefined)

    render(
      <ProjectView
        project={adminProject}
        detail={adminDetail}
        detailLoading={false}
        detailError={null}
        machines={[ownerMachine, adminMachine]}
        sessions={[]}
        currentUserId="u-admin"
        origin="https://workspace.example"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={onCreateInvitation}
        onRevokeInvitation={vi.fn()}
        onUpdateMemberRole={onUpdateMemberRole}
        onRemoveMember={vi.fn()}
        onLeaveProject={onLeaveProject}
        onBindDevice={onBindDevice}
        onRemoveBoundDevice={onRemoveBoundDevice}
        devices={[{
          id: 'dev-admin-ssh',
          name: 'admin-jumpbox',
          type: 'ssh',
          endpoint: 'ssh://10.0.2.9:22',
          version: 1,
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        }]}
      />,
    )

    // Dual machine categories in 执行与设备 tab
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    const execSection = screen.getByRole('region', { name: '执行 Agent 的机器' })
    expect(within(execSection).getByText('创建者机器')).toBeTruthy()
    expect(within(execSection).getByText('由 Owner 关联')).toBeTruthy()
    expect(within(execSection).getByRole('button', { name: '关联执行机器' })).toBeTruthy()

    const targetSection = screen.getByRole('region', { name: '交给 Agent 使用的机器' })
    expect(within(targetSection).getByText('prod-db')).toBeTruthy()
    expect(within(targetSection).getByText('由 Owner 关联')).toBeTruthy()
    // Admin cannot change mode of Owner's device, but can bind their own device via onBindDevice
    expect(within(targetSection).queryByRole('button', { name: /设备 prod-db 权限档位/ })).toBeNull()
    fireEvent.click(within(targetSection).getByRole('button', { name: '绑定设备' }))
    const devDialog = screen.getByRole('dialog', { name: '绑定设备' })
    fireEvent.click(within(devDialog).getByRole('button', { name: '确认绑定' }))
    await waitFor(() => expect(onBindDevice).toHaveBeenCalledWith('proj-1', { deviceId: 'dev-admin-ssh', mode: 'ask' }))

    // Members tab: inline role change, active invite copy, permanent+unlimited invite creation, self-leave
    fireEvent.click(screen.getByRole('tab', { name: '成员' }))
    const inviteSection = screen.getByRole('region', { name: '项目邀请' })
    expect(within(inviteSection).getByText('已用 3 / ∞ 次')).toBeTruthy()
    expect(within(inviteSection).getByText('永久有效')).toBeTruthy()
    fireEvent.click(within(inviteSection).getByRole('button', { name: /复制邀请链接/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://workspace.example/#invite=invite_reusable_token_123456789012'))

    // Create permanent + unlimited admin invitation
    fireEvent.click(within(inviteSection).getByRole('button', { name: '生成邀请链接' }))
    const inviteDialog = screen.getByRole('dialog', { name: '生成邀请链接' })
    fireEvent.click(within(inviteDialog).getByRole('button', { name: /^受邀权限/ }))
    fireEvent.click(screen.getByRole('option', { name: /可管理 \(admin\)/ }))
    fireEvent.click(within(inviteDialog).getByRole('button', { name: /^链接有效期/ }))
    fireEvent.click(screen.getByRole('option', { name: '永久有效' }))
    fireEvent.click(within(inviteDialog).getByRole('button', { name: /^可使用次数/ }))
    fireEvent.click(screen.getByRole('option', { name: '无限次数' }))
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '创建邀请链接' }))
    await waitFor(() => expect(onCreateInvitation).toHaveBeenCalledWith('proj-1', {
      role: 'admin',
      permanent: true,
      unlimitedUses: true,
    }))
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '完成' }))

    // Change Editor's role inline to 可管理
    fireEvent.click(screen.getByRole('button', { name: /成员 Editor 权限/ }))
    fireEvent.click(screen.getByRole('option', { name: /可管理/ }))
    await waitFor(() => expect(onUpdateMemberRole).toHaveBeenCalledWith('proj-1', 'u-editor', 'admin'))

    // Non-owner self-leave shows confirmation mentioning auto-unbind
    fireEvent.click(screen.getByRole('button', { name: '退出项目' }))
    const leaveDialog = screen.getByRole('dialog', { name: '退出项目？' })
    expect(leaveDialog.textContent).toContain('自动解绑')
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '确认退出' }))
    await waitFor(() => expect(onLeaveProject).toHaveBeenCalledWith('proj-1'))
  })

  it('creates a project without protocol templates', async () => {
    const onCreateBlank = vi.fn().mockResolvedValue(undefined)
    const blankView = render(<CreateProjectModal close={vi.fn()} onCreate={onCreateBlank} />)

    expect(screen.queryByRole('radiogroup', { name: '项目模板' })).toBeNull()
    fireEvent.change(screen.getByLabelText(/项目名称/), { target: { value: '默认空白项目' } })
    fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
    await waitFor(() => expect(onCreateBlank).toHaveBeenCalledWith('默认空白项目'))
    blankView.unmount()
  })

  it('defaults CreateProjectModal to Agent initialization when available, supports one-click detected repo chips, and separates manual modes cleanly', async () => {
    const onStartAgentBootstrap = vi.fn().mockResolvedValue(true)
    const onCreate = vi.fn().mockResolvedValue(undefined)
    const onProbeWorkspace = vi.fn(async () => ({
      roots: ['D:\\project'],
      entries: [
        {
          name: 'ai-builder',
          path: 'D:\\project\\ai-builder',
          isGitRepo: true,
          gitBranch: 'main',
          gitRemoteUrl: 'https://github.com/yttydcs/forkself.git',
          gitRemoteFingerprint: 'github.com/yttydcs/forkself',
          dirtyCount: 0,
          hasAgentsMd: true,
          skillCount: 0,
        },
        {
          name: 'plain-folder',
          path: 'D:\\project\\plain-folder',
          isGitRepo: false,
          dirtyCount: 0,
          hasAgentsMd: false,
          skillCount: 0,
        },
      ],
    }))

    render(
      <CreateProjectModal
        close={vi.fn()}
        machines={[{ ...machine, name: 'DEV-BOX · 本机', os: 'windows', roots: ['D:\\project'] }]}
        currentUserId="u-owner"
        onProbeWorkspace={onProbeWorkspace}
        onStartAgentBootstrap={onStartAgentBootstrap}
        onCreate={onCreate}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: '新建项目' })
    const modeGroup = within(dialog).getByRole('group', { name: '创建方式' })
    expect(within(modeGroup).getByRole('button', { name: /让 Agent 初始化/ }).getAttribute('aria-pressed')).toBe('true')
    // Manual form fields must not clutter the Agent bootstrap tab
    expect(within(dialog).queryByLabelText(/^项目名称/)).toBeNull()
    expect(within(dialog).queryByLabelText(/^Git 仓库地址/)).toBeNull()

    // Detected Git repo appears as a one-click chip; plain non-git folder without AGENTS.md is omitted
    const repoChip = await within(dialog).findByRole('button', { name: 'ai-builder' })
    expect(within(dialog).queryByRole('button', { name: 'plain-folder' })).toBeNull()
    fireEvent.click(repoChip)

    const promptInput = within(dialog).getByLabelText(/告诉 Agent 要接入什么仓库或项目/) as HTMLTextAreaElement
    expect(promptInput.value).toContain('D:\\project\\ai-builder')

    fireEvent.click(within(dialog).getByRole('button', { name: '开始初始化' }))
    await waitFor(() =>
      expect(onStartAgentBootstrap).toHaveBeenCalledWith(
        expect.objectContaining({
          machineId: 'm-1',
          harnessId: 'codex',
          cwd: 'D:\\project\\ai-builder',
          prompt: expect.stringContaining('projects.manage'),
        }),
      ),
    )

    // Switch to 本机目录 tab: shows actual root path instead of internal "允许根目录" jargon and hides Git URL field
    fireEvent.click(within(modeGroup).getByRole('button', { name: /本机目录/ }))
    expect(await within(dialog).findByText('D:\\project')).toBeTruthy()
    expect(within(dialog).queryByText('允许根目录')).toBeNull()
    expect(within(dialog).queryByLabelText(/^Git 仓库地址/)).toBeNull()

    // Switch to 空白项目 tab: clean two-field form without leaking previous inputs
    fireEvent.click(within(modeGroup).getByRole('button', { name: /空白项目/ }))
    fireEvent.change(within(dialog).getByLabelText(/^项目名称/), { target: { value: '独立策划空间' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('独立策划空间'))
  })

  it('shows owner-only Delete Project danger section in ProjectView settings and enforces exact project name confirmation', async () => {
    const onDeleteProject = vi.fn().mockResolvedValue(undefined)
    const nonOwnerView = render(
      <ProjectView
        project={{ ...project, name: 'AI Builder Legacy', myRole: 'admin' }}
        detail={{ project: { ...project, name: 'AI Builder Legacy', myRole: 'admin' }, members: [], locations: [], invitations: [] }}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-admin"
        origin="http://127.0.0.1:24119"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={vi.fn()}
        onDeleteProject={onDeleteProject}
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    expect(screen.queryByRole('region', { name: '删除项目' })).toBeNull()
    nonOwnerView.unmount()

    render(
      <ProjectView
        project={{ ...project, name: 'AI Builder Legacy', myRole: 'owner' }}
        detail={{ project: { ...project, name: 'AI Builder Legacy', myRole: 'owner' }, members: [], locations: [], invitations: [] }}
        detailLoading={false}
        detailError={null}
        machines={[machine]}
        sessions={[]}
        currentUserId="u-owner"
        origin="http://127.0.0.1:24119"
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn()}
        onRemoveLocation={vi.fn()}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn()}
        onRemoveMember={vi.fn()}
        onUpdateProject={vi.fn()}
        onDeleteProject={onDeleteProject}
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    const deleteSection = screen.getByRole('region', { name: '删除项目' })
    fireEvent.click(within(deleteSection).getByRole('button', { name: '删除项目' }))

    const dialog = screen.getByRole('dialog', { name: '删除项目' })
    const confirmBtn = within(dialog).getByRole('button', { name: '永久删除项目' }) as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(true)

    const input = within(dialog).getByPlaceholderText('AI Builder Legacy')
    fireEvent.change(input, { target: { value: 'Wrong' } })
    expect(confirmBtn.disabled).toBe(true)

    fireEvent.change(input, { target: { value: 'AI Builder Legacy' } })
    expect(confirmBtn.disabled).toBe(false)
    fireEvent.click(confirmBtn)

    await waitFor(() => expect(onDeleteProject).toHaveBeenCalledWith(project.id, 'AI Builder Legacy'))
  })
})

