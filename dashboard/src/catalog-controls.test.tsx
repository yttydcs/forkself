import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { parseMachine } from './api'
import { DirectoriesView, HarnessesView } from './management-views'
import type { InspectInput, InspectResult, Machine, Operation, Project } from './types'

const capabilities = { models: true, modelSelection: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false }
const catalog: InspectResult = {
  kind: 'catalog',
  capabilities,
  catalog: { state: 'ready', modelId: 'a', fetchedAt: '2026-11-28T00:00:00Z' },
  models: [
    { id: 'a', name: 'Model A' },
    { id: 'b', name: 'Model B' },
  ],
}
const machine: Machine = {
  id: 'm',
  name: 'Machine',
  ownerId: 'owner',
  online: true,
  revoked: false,
  sessionConfig: true,
  os: 'linux',
  arch: 'amd64',
  version: '1',
  instanceId: 'i',
  capacity: 4,
  roots: ['/project'],
  lastSeen: '2026-11-28T00:00:00Z',
  harnesses: [
    {
      id: 'gemini',
      name: 'Gemini CLI',
      protocol: 'acp',
      available: true,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true },
    },
  ],
}

describe('cache-first catalog and explicit native refresh', () => {
  it('displays a device plugin version only on the reported Harness', () => {
    const custom = { ...machine.harnesses[0], id: 'local-acp', name: 'Local Agent', pluginVersion: 'v1.2.3-rc1' }
    const parsed = parseMachine({ ...machine, harnesses: [custom, ...machine.harnesses] })
    expect(() => parseMachine({ ...machine, harnesses: [{ ...custom, pluginVersion: 23 }] })).toThrow(/插件版本/)
    render(
      <HarnessesView
        machines={[parsed]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={async () => catalog}
      />,
    )
    const row = screen.getByRole('button', { name: 'Local Agent 能力与历史' })
    expect(row.textContent).toContain('设备插件 · v1.2.3-rc1')
    expect(screen.getByRole('button', { name: 'Gemini CLI 能力与历史' }).textContent).not.toContain('设备插件')
  })

  it('shows tooltips for the working directory and described native tokens', async () => {
    const result: InspectResult = {
      ...catalog,
      capabilities: { ...capabilities, commands: true },
      tokens: [
        { id: 'review', kind: 'command', name: 'review', prefix: '/', insertText: '/review', description: 'Review changes' },
        { id: 'clear', kind: 'command', name: 'clear', prefix: '/', insertText: '/clear' },
      ],
    }
    const view = render(
      <HarnessesView
        machines={[machine]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={async () => result}
      />,
    )

    const token = await screen.findByText('/review')
    const directory = screen.getByRole('button', { name: /^工作目录/ })
    expect(view.container.querySelector('[title]')).toBeNull()

    for (const [trigger, label] of [[token, 'Review changes'], [directory, '/project']] as const) {
      fireEvent.mouseEnter(trigger)
      expect(screen.getByRole('tooltip').textContent).toBe(label)
      fireEvent.mouseLeave(trigger)
    }
    fireEvent.mouseEnter(screen.getByText('/clear'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('keeps cached models through an explicit model refresh and cancels via the actual operation', async () => {
    let resolve!: (value: InspectResult) => void
    let refreshSignal: AbortSignal | undefined
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput, signal?: AbortSignal, onCreated?: (value: Operation) => void) => {
      if (input.forceRefresh) {
        refreshSignal = signal
        onCreated?.({ id: 'native-refresh', machineId: 'm', harnessId: 'gemini', kind: 'catalog', status: 'pending', createdAt: 'now', expiresAt: 'later' })
        return new Promise<InspectResult>((done) => {
          resolve = done
        })
      }
      return { ...catalog, kind: input.kind }
    })
    const cancel = vi.fn(async () => true)
    render(
      <HarnessesView
        machines={[machine]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        initialMachineId="m"
        initialCwd="/project"
        initialHarnessId="gemini"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={onInspect}
        onCancelInspect={cancel}
      />,
    )
    await screen.findByRole('button', { name: '模型 默认模型' })
    expect(onInspect.mock.calls.filter(([, , input]) => input.kind === 'catalog')[0][2].forceRefresh).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    fireEvent.click(screen.getByRole('button', { name: '选择模型 Model B' }))
    fireEvent.click(screen.getByRole('button', { name: '刷新模型与设置' }))
    await screen.findByRole('button', { name: '取消读取' })
    expect(onInspect.mock.calls.some(([, , input]) => input.forceRefresh === true && input.modelId === 'b')).toBe(true)
    expect(screen.getByRole('button', { name: '模型 Model B' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消读取' }))
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('native-refresh'))
    expect(refreshSignal?.aborted).toBe(true)
    await act(async () => {
      resolve({ ...catalog, models: [{ id: 'stale', name: 'Stale result' }] })
    })
    expect(screen.queryByText('Stale result')).toBeNull()
    expect(screen.getAllByText(/已取消刷新请求/).length).toBeGreaterThan(0)
  })

  it('does not warm another account machine or an unadvertised Node capability, and avoids misleading unloaded hints', async () => {
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput) => ({
      kind: input.kind,
      capabilities: { ...capabilities, models: false, modelSelection: false },
      catalog: { state: 'unloaded' as const },
      models: [],
    }))
    render(
      <HarnessesView
        machines={[{ ...machine, sessionConfig: undefined }]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        initialMachineId="m"
        initialCwd="/project"
        initialHarnessId="gemini"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={onInspect}
        onCancelInspect={vi.fn()}
      />,
    )
    expect(await screen.findByText('尚未读取原生模型目录。')).toBeTruthy()
    expect(screen.queryByText(/点击「刷新模型与设置」后获取/)).toBeNull()
    expect(screen.queryByText('更多能力')).toBeNull()
    expect(screen.queryByText(/未返回可枚举模型/)).toBeNull()
    expect(screen.getByRole('button', { name: '刷新模型与设置' }).hasAttribute('disabled')).toBe(true)
    expect(onInspect.mock.calls.every(([, , input]) => !input.forceRefresh)).toBe(true)
  })

  it('shows accurate cold read failure on succeeded RPC unloaded+error and prioritizes loading on retry', async () => {
    let resolveRetry!: (value: InspectResult) => void
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput) => {
      if (input.forceRefresh) {
        return new Promise<InspectResult>((done) => {
          resolveRetry = done
        })
      }
      return {
        kind: input.kind,
        capabilities: { ...capabilities, models: false, modelSelection: false },
        catalog: { state: 'unloaded' as const, error: '适配器初始化失败：未检测到有效凭据' },
        models: [],
      }
    })
    render(
      <HarnessesView
        machines={[machine]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        initialMachineId="m"
        initialCwd="/project"
        initialHarnessId="gemini"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={onInspect}
        onCancelInspect={vi.fn()}
      />,
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('目录读取失败：适配器初始化失败：未检测到有效凭据')
    expect(alert.textContent).not.toContain('保留上次结果')
    expect(screen.queryByText(/尚未读取原生模型目录/)).toBeNull()

    // Retrying switches to loading state and hides stale cold error until settled
    const refreshBtn = screen.getByRole('button', { name: '刷新模型与设置' }) as HTMLButtonElement
    expect(refreshBtn.disabled).toBe(false)
    fireEvent.click(refreshBtn)
    await screen.findByRole('button', { name: '读取中…' })
    expect(screen.queryByRole('alert')).toBeNull()

    await act(async () => {
      resolveRetry({
        kind: 'catalog',
        capabilities: { ...capabilities, models: false, modelSelection: false },
        catalog: { state: 'unloaded' },
        models: [],
      })
    })
    expect(await screen.findByText(/尚未读取原生模型目录/)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('preserves last-good message and selected model when explicit refresh returns stale+error', async () => {
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput): Promise<InspectResult> => {
      if (input.forceRefresh) {
        return {
          ...catalog,
          kind: input.kind,
          catalog: { state: 'stale', modelId: 'b', fetchedAt: '2026-11-28T00:00:00Z', error: '原生刷新超时' },
        }
      }
      return { ...catalog, kind: input.kind }
    })
    render(
      <HarnessesView
        machines={[machine]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        initialMachineId="m"
        initialCwd="/project"
        initialHarnessId="gemini"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={onInspect}
        onCancelInspect={vi.fn()}
      />,
    )

    await screen.findByRole('button', { name: '模型 默认模型' })
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    fireEvent.click(screen.getByRole('button', { name: '选择模型 Model B' }))
    fireEvent.click(screen.getByRole('button', { name: '刷新模型与设置' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('目录刷新失败，保留上次结果：原生刷新超时')
    expect(screen.getByRole('button', { name: '模型 Model B' })).toBeTruthy()
    expect(screen.queryByText(/尚未读取原生模型目录/)).toBeNull()
  })

  it('decouples catalog and history refresh buttons, preserves active preview, and isolates cancel errors from inspectError', async () => {
    const nativeCaps = { ...capabilities, nativeSessions: true, nativeHistory: true }
    let resolveForce!: (value: InspectResult) => void
    let historyRefreshCount = 0
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput, _signal?: AbortSignal, onCreated?: (op: Operation) => void): Promise<InspectResult> => {
      if (input.kind === 'catalog') {
        if (input.forceRefresh) {
          onCreated?.({ id: 'op-cancel-fail', machineId: 'm', harnessId: 'gemini', kind: 'catalog', status: 'pending', createdAt: 'now', expiresAt: 'later' })
          return new Promise<InspectResult>((done) => {
            resolveForce = done
          })
        }
        return { ...catalog, capabilities: nativeCaps }
      }
      if (input.kind === 'native_sessions') {
        historyRefreshCount += 1
        return {
          kind: 'native_sessions',
          capabilities: nativeCaps,
          nativeSessions: [{ id: 'nat-1', title: `原生线程 v${historyRefreshCount}`, cwd: '/project' }],
        }
      }
      return {
        kind: 'native_session',
        capabilities: nativeCaps,
        nativeSession: {
          id: 'nat-1',
          title: '原生线程 v1',
          cwd: '/project',
          messages: [{ role: 'assistant', text: '正在预览的会话内容' }],
        },
      }
    })
    const cancel = vi.fn().mockRejectedValue(new Error('取消通道超时'))

    render(
      <HarnessesView
        machines={[machine]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        initialMachineId="m"
        initialCwd="/project"
        initialHarnessId="gemini"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={onInspect}
        onCancelInspect={cancel}
      />,
    )

    await screen.findByText('原生线程 v1')
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    await screen.findByText('正在预览的会话内容')

    // Refreshing catalog does NOT clear native session preview or refetch native_sessions
    fireEvent.click(screen.getByRole('button', { name: '刷新模型与设置' }))
    await screen.findByRole('button', { name: '取消读取' })
    expect(screen.getByText('正在预览的会话内容')).toBeTruthy()
    expect(historyRefreshCount).toBe(1)

    // Refreshing history is NOT blocked while loadingCatalog is true
    const refreshHistoryBtn = screen.getByRole('button', { name: '刷新历史' }) as HTMLButtonElement
    expect(refreshHistoryBtn.disabled).toBe(false)
    fireEvent.click(refreshHistoryBtn)
    await screen.findByText('原生线程 v2')

    // Failing cancel does NOT populate inspectError or render 重试查询
    fireEvent.click(screen.getByRole('button', { name: '取消读取' }))
    await screen.findByRole('alert')
    expect(screen.getAllByText(/取消请求未确认：取消通道超时/).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '重试查询' })).toBeNull()

    await act(async () => {
      resolveForce({ ...catalog, capabilities: nativeCaps })
    })
  })

  it('uses valid inline elements inside Harness toggle button, avoids green dot for installed status, and labels online+revoked machines as 已撤销', () => {
    const revokedButOnline: Machine = {
      ...machine,
      id: 'm-revoked',
      name: '已吊销节点',
      online: true,
      revoked: true,
      harnesses: [{ ...machine.harnesses[0], reason: '节点不可用' }],
    }
    const { container } = render(
      <HarnessesView
        machines={[revokedButOnline]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner"
        initialMachineId="m-revoked"
        initialCwd="/project"
        initialHarnessId="gemini"
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onInspect={vi.fn()}
      />,
    )

    const toggleButton = screen.getByRole('button', { name: 'Gemini CLI 能力与历史' })
    expect(toggleButton.querySelector('div, p')).toBeNull()
    expect(toggleButton.querySelector('.presence-dot')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^执行机器/ }))
    const option = screen.getByRole('option', { name: /已吊销节点/ })
    expect(option.textContent).toContain('已撤销')
    expect(option.querySelector('.presence-dot')?.getAttribute('aria-label')).toBe('已撤销')
    expect(container.querySelector('.presence-dot.online')).toBeNull()
  })

  it('avoids empty-state flash while DirectoriesView project details load and avoids duplicate empty blocks', () => {
    const proj: Project = {
      id: 'p-1',
      name: '测试项目',
      ownerId: 'owner',
      createdAt: '2026-11-28T00:00:00Z',
      updatedAt: '2026-11-28T00:00:00Z',
      myRole: 'owner',
    }

    const view = render(
      <DirectoriesView
        machines={[]}
        projects={[proj]}
        projectDetails={{}}
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenMachines={vi.fn()}
      />,
    )
    expect(screen.getByText('正在加载目录配置…')).toBeTruthy()
    expect(screen.queryByText(/当前筛选下没有已绑定的项目目录/)).toBeNull()
    expect(screen.queryByText(/当前账号下还没有可用执行机器/)).toBeNull()

    view.rerender(
      <DirectoriesView
        machines={[]}
        projects={[proj]}
        projectDetails={{ 'p-1': { project: proj, members: [], locations: [] } }}
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenMachines={vi.fn()}
      />,
    )
    expect(screen.getByText('当前账号下还没有可用执行机器。')).toBeTruthy()
    expect(screen.queryByText(/当前筛选下没有已绑定的项目目录/)).toBeNull()

    view.rerender(
      <DirectoriesView
        machines={[machine]}
        projects={[proj]}
        projectDetails={{ 'p-1': { project: proj, members: [], locations: [] } }}
        onLoadProject={vi.fn()}
        onStartChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenMachines={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: '新建对话' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '在此目录对话' })).toBeNull()
  })
})
