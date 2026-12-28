import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { isDirectoryWithinRoots, selectCapableMachine, summarizeDirectoryLabel } from './composer-helpers'
import { NewConversationPage } from './new-conversation'
import type { InspectResult, Machine, Project, ProjectDetail } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const ownedMachine: Machine = {
  id: 'm-1',
  ownerId: 'u-1',
  name: '开发电脑',
  os: 'windows',
  arch: 'amd64',
  version: '1',
  instanceId: 'i-1',
  capacity: 2,
  roots: ['C:\\Projects'],
  harnesses: [
    { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities },
    { id: 'pi', name: 'Pi', protocol: 'pi-rpc', available: true, capabilities },
  ],
  lastSeen: '2026-11-28T00:00:00Z',
  online: true,
  revoked: false,
}
const project: Project = {
  id: 'p-1',
  name: '共享项目',
  ownerId: 'u-1',
  createdAt: '2026-11-28T00:00:00Z',
  updatedAt: '2026-11-28T00:00:00Z',
  myRole: 'editor',
}
const viewerProject: Project = { ...project, id: 'p-viewer', name: '只读项目', myRole: 'viewer' }
const details: Record<string, ProjectDetail> = {
  'p-1': {
    project,
    members: [],
    locations: [
      { id: 'loc-1', projectId: 'p-1', machineId: 'm-1', cwd: 'C:\\Projects\\repo-a', name: '仓库 A', createdAt: '2026-11-28T00:00:00Z' },
      { id: 'loc-2', projectId: 'p-1', machineId: 'm-1', cwd: 'C:\\Projects\\repo-b', name: '仓库 B', createdAt: '2026-11-28T00:00:00Z' },
    ],
  },
  'p-viewer': {
    project: viewerProject,
    members: [],
    locations: [{ id: 'loc-v', projectId: 'p-viewer', machineId: 'm-1', cwd: 'C:\\Projects\\repo-v', createdAt: '2026-11-28T00:00:00Z' }],
  },
}

const inspectCatalog: InspectResult = {
  kind: 'catalog',
  capabilities: { models: true, skills: true, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true },
  models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', isDefault: true }, { id: 'o4-mini', name: 'o4-mini' }],
  tokens: [{ id: 's-1', kind: 'skill', prefix: '$', name: 'lint', insertText: '$lint' }],
}

describe('new session HTTP MCP settings', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
  })
  const machine: Machine = {
    ...ownedMachine,
    sessionMcp: true,
    harnesses: [
      { id: 'opencode', name: 'OpenCode', protocol: 'acp', available: true, capabilities },
      { id: 'qwen', name: 'Qwen Code', protocol: 'acp', available: true, capabilities },
      ...ownedMachine.harnesses,
    ],
  }
  const options = Array.from({ length: 9 }, (_, i) => ({ id: 'cfg-' + i, name: '服务 ' + i, filename: i + '.json', category: 'mcp', kind: 'json' }))
  const response = { configurations: [...options,
    { id: 'other', name: '普通配置', category: 'general', kind: 'json' },
    { id: 'text', name: '文本配置', category: 'mcp', kind: 'text' },
  ] }
  function props() {
    return {
      machines: [machine, { ...machine, id: 'm-2', name: '备用设备' }],
      sessions: [], projects: [project], projectDetails: details, currentUserId: machine.ownerId,
      initialMachineId: machine.id, draft: '查看状态', onDraftChange: vi.fn(), inspectCache: {},
      onLoadProject: vi.fn(), onEnsureCatalog: vi.fn(), onStart: vi.fn().mockResolvedValue(false),
      onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenMachines: vi.fn(), onOpenHarnesses: vi.fn(),
      mcpApi: { configurations: vi.fn().mockResolvedValue(response), configuration: vi.fn(), configurationVariables: vi.fn() },
    }
  }
  function openPicker() {
    fireEvent.click(screen.getByRole('button', { name: /^(运行设置|模型 GPT-5 Codex)/ }))
    fireEvent.click(screen.getByRole('button', { name: /^HTTP MCP/ }))
  }

  it('uses the model settings menu and submits at most eight personal MCP JSON IDs with no credential reads', async () => {
    const input = props()
    const cache = { 'm-1::opencode::C:\\Projects\\repo-a::p-1': { result: inspectCatalog, loading: false } }
    render(<NewConversationPage {...input} initialProjectId="p-1" inspectCache={cache} />)
    fireEvent.click(screen.getByRole('button', { name: /模型 GPT-5 Codex/ }))
    expect(input.mcpApi.configurations).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^HTTP MCP/ }))
    const checks = await screen.findAllByRole<HTMLInputElement>('checkbox')
    expect(checks).toHaveLength(9)
    expect(checks.every(item => !item.checked)).toBe(true)
    checks.slice(0, 8).forEach(item => fireEvent.click(item))
    expect(checks[8].disabled).toBe(true)
    fireEvent.click(checks[0])
    expect(checks[8].disabled).toBe(false)
    fireEvent.click(checks[8])
    fireEvent.click(screen.getByRole('button', { name: '确认' }))
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(input.onStart).toHaveBeenCalledOnce())
    const [request, message] = input.onStart.mock.calls[0]
    expect(request).toMatchObject({ projectId: project.id, harnessId: 'opencode', autoApprove: false, mcpResourceIds: options.slice(1).map(item => item.id) })
    expect(message).not.toHaveProperty('mcpResourceIds')
    expect(input.mcpApi.configuration).not.toHaveBeenCalled()
    expect(input.mcpApi.configurationVariables).not.toHaveBeenCalled()
  })

  it('does not offer MCP on unadvertised, shared, cluster, non-ACP, or resume targets', () => {
    const input = props()
    const view = render(<NewConversationPage {...input} />)
    expect(screen.getByRole('button', { name: '运行设置' })).toBeTruthy()
    for (const target of [
      { ...machine, sessionMcp: undefined }, { ...machine, sessionMcp: false },
      { ...machine, ownerId: 'other' }, { ...machine, ownerId: undefined },
      { ...machine, kind: 'kubernetes_cluster' as const }, { ...ownedMachine, sessionMcp: true },
    ]) {
      view.rerender(<NewConversationPage key={JSON.stringify(target)} {...input} machines={[target]} initialProjectId="p-1" />)
      expect(screen.queryByRole('button', { name: '运行设置' })).toBeNull()
    }
    view.rerender(<NewConversationPage {...input} resumeSessionId="native" />)
    expect(screen.queryByRole('button', { name: '运行设置' })).toBeNull()
    expect(input.mcpApi.configurations).not.toHaveBeenCalled()
  })

  it.each([
    ['对话范围', '共享项目', '个人对话'],
    ['执行机器', '备用设备', '开发电脑'],
    ['Harness', 'Qwen Code CLI', 'OpenCode CLI'],
  ])('discards the selection even after returning to the same %s', async (label, target, original) => {
    const input = props()
    render(<NewConversationPage {...input} />)
    openPicker()
    fireEvent.click((await screen.findAllByRole('checkbox'))[0])
    fireEvent.click(screen.getByRole('button', { name: '确认' }))
    for (const name of [target, original]) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp('^' + label + ' ') }))
      fireEvent.click(screen.getByRole('option', { name }))
    }
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(input.onStart).toHaveBeenCalledOnce())
    expect(input.onStart.mock.calls[0][0]).not.toHaveProperty('mcpResourceIds')
  })

  it('supports retry and cancellation without adding MCP to the conversation', async () => {
    const input = props()
    input.mcpApi.configurations.mockRejectedValueOnce(new Error('unavailable'))
    render(<NewConversationPage {...input} />)
    openPicker()
    fireEvent.click(await screen.findByRole('button', { name: '重试' }))
    fireEvent.click((await screen.findAllByRole('checkbox'))[0])
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(input.onStart).toHaveBeenCalledOnce())
    expect(input.onStart.mock.calls[0][0]).not.toHaveProperty('mcpResourceIds')
  })
})

describe('NewConversationPage', () => {
  it('submits the ready local preview separately even while the parent snapshot still says uploading', async () => {
    const onStart = vi.fn().mockResolvedValue(false)
    const file = new File(['png'], 'shot.png', { type: 'image/png' })
    const uploaded = { assetId: 'asset_shot', name: file.name, mediaType: file.type, size: file.size, previewable: true }
    const pending = {
      localId: 'att-1', name: file.name, mediaType: file.type, size: file.size,
      file, status: 'uploading' as const, previewUrl: 'blob:shot',
    }
    render(<NewConversationPage
      machines={[ownedMachine]} sessions={[]} projects={[]} projectDetails={{}} currentUserId="u-1"
      draft="" onDraftChange={vi.fn()} inspectCache={{}} onLoadProject={vi.fn()} onEnsureCatalog={vi.fn()}
      onStart={onStart} onUploadAsset={vi.fn().mockResolvedValue(uploaded)}
      onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenMachines={vi.fn()} onOpenHarnesses={vi.fn()}
      snapshot={{
        projectId: '', machineId: ownedMachine.id, harnessId: 'codex', cwd: ownedMachine.roots[0],
        modelId: '', modelReviewed: true, attachments: [pending],
      }}
    />)
    const send = screen.getByRole<HTMLButtonElement>('button', { name: '开始对话' })
    await waitFor(() => expect(send.disabled).toBe(false))
    fireEvent.click(send)
    expect(onStart).toHaveBeenCalledOnce()
    const [, message, local] = onStart.mock.calls[0]
    expect(message.attachments).toStrictEqual([uploaded])
    expect(local).toMatchObject([{ assetId: uploaded.assetId, status: 'ready', previewUrl: 'blob:shot' }])
    expect(pending.status).toBe('uploading')
  })

  it('waits for project locations before probing a default managed directory', async () => {
    const onEnsureCatalog = vi.fn()
    const props = {
      machines: [ownedMachine], sessions: [], projects: [{ ...project, myRole: 'owner' as const }], currentUserId: 'u-1',
      initialProjectId: project.id, draft: '', onDraftChange: vi.fn(), inspectCache: {}, onLoadProject: vi.fn(),
      onEnsureCatalog, onStart: vi.fn(), onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenMachines: vi.fn(), onOpenHarnesses: vi.fn(),
    }
    const view = render(<NewConversationPage {...props} projectDetails={{}} />)
    expect(onEnsureCatalog).not.toHaveBeenCalled()
    view.rerender(<NewConversationPage {...props} projectDetails={details} />)
    await waitFor(() => expect(onEnsureCatalog).toHaveBeenCalledWith(expect.objectContaining({
      projectId: project.id, cwd: details[project.id].locations[0].cwd,
    })))
    expect(onEnsureCatalog).toHaveBeenCalledTimes(1)
  })

  it('requires explicit model review after an unknown native configuration without auto-sending the retained draft', () => {
    const start = vi.fn()
    render(<NewConversationPage machines={[ownedMachine]} sessions={[]} projects={[]} projectDetails={{}} currentUserId="u-1" draft="保留的消息" onDraftChange={vi.fn()} requireModelReview initialMachineId="m-1" onLoadProject={vi.fn()} inspectCache={{}} onEnsureCatalog={vi.fn()} onStart={start} onCreateProject={vi.fn()} onOpenMachines={vi.fn()} onOpenProject={vi.fn()} onOpenHarnesses={vi.fn()} />)
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '使用默认配置' }))
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('保留的消息')
    expect(start).not.toHaveBeenCalled()
  })
  it('keeps Windows and Linux descendants within declared roots without treating siblings or traversal as bindings', () => {
    expect(isDirectoryWithinRoots('c:\\Projects\\repo', ['C:\\Projects'], 'windows')).toBe(true)
    expect(isDirectoryWithinRoots('/work/repo', ['/work'], 'linux')).toBe(true)
    expect(isDirectoryWithinRoots('/work-other', ['/work'], 'linux')).toBe(false)
    expect(isDirectoryWithinRoots('/work/../private', ['/work'], 'linux')).toBe(false)
    expect(isDirectoryWithinRoots('C:\\Projects-other', ['C:\\Projects'], 'windows')).toBe(false)
  })

  it.each(['directory', 'harness'] as const)('requires explicit reselection when a recovered %s no longer exists', (kind) => {
    const onStart = vi.fn(), onEnsureCatalog = vi.fn()
    render(<NewConversationPage machines={[ownedMachine]} sessions={[]} projects={[project]} projectDetails={details} currentUserId="u-1" draft="保留原上下文" onDraftChange={vi.fn()} initialProjectId="p-1" initialMachineId="m-1" initialHarnessId={kind === 'harness' ? 'removed-harness' : 'codex'} initialCwd={kind === 'directory' ? 'C:\\Removed' : 'C:\\Projects\\repo-a'} onLoadProject={vi.fn()} inspectCache={{}} onEnsureCatalog={onEnsureCatalog} onStart={onStart} onCreateProject={vi.fn()} onOpenMachines={vi.fn()} onOpenProject={vi.fn()} onOpenHarnesses={vi.fn()} />)
    const button = screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(onStart).not.toHaveBeenCalled()
    expect(onEnsureCatalog).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain(kind === 'directory' ? '所选工作目录已不在当前允许范围内' : '所选 Harness 已不可用')
  })

  it('requires confirmation or explicit default choice for a remembered model before cold ACP negotiation', () => {
    const onStart = vi.fn()
    render(<NewConversationPage machines={[ownedMachine]} sessions={[]} projects={[]} projectDetails={{}} currentUserId="u-1" draft="保留模型" onDraftChange={vi.fn()} initialMachineId="m-1" initialModelId="remembered-model" onLoadProject={vi.fn()} inspectCache={{}} onEnsureCatalog={vi.fn()} onStart={onStart} onCreateProject={vi.fn()} onOpenMachines={vi.fn()} onOpenProject={vi.fn()} onOpenHarnesses={vi.fn()} />)
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('remembered-model')
    fireEvent.click(screen.getByRole('button', { name: '使用默认模型' }))
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)
    expect(onStart).not.toHaveBeenCalled()
  })

  it('does not silently fall back from an explicitly requested shared machine to an owned personal machine', () => {
    const onStart = vi.fn()
    render(<NewConversationPage machines={[ownedMachine, { ...ownedMachine, id: 'shared', ownerId: 'other-owner' }]} sessions={[]} projects={[]} projectDetails={{}} currentUserId="u-1" draft="在共享电脑执行" onDraftChange={vi.fn()} initialMachineId="shared" onLoadProject={vi.fn()} inspectCache={{}} onEnsureCatalog={vi.fn()} onStart={onStart} onCreateProject={vi.fn()} onOpenMachines={vi.fn()} onOpenProject={vi.fn()} onOpenHarnesses={vi.fn()} />)
    expect(screen.getByText('当前范围无法使用所选机器。请选择对应项目或其他机器。')).toBeTruthy()
    const start = screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement
    expect(start.disabled).toBe(true)
    fireEvent.click(start)
    expect(onStart).not.toHaveBeenCalled()
  })

  it('restores a negotiated model from a recovered draft without starting automatically', () => {
    const onStart = vi.fn()
    const props = {
      machines: [ownedMachine], sessions: [], projects: [], projectDetails: {}, currentUserId: 'u-1',
      draft: '恢复的草稿', onDraftChange: vi.fn(), initialMachineId: 'm-1', initialHarnessId: 'codex',
      initialCwd: 'C:\\Projects', initialModelId: 'o4-mini', onLoadProject: vi.fn(), onEnsureCatalog: vi.fn(),
      onStart, onCreateProject: vi.fn(), onOpenMachines: vi.fn(), onOpenProject: vi.fn(), onOpenHarnesses: vi.fn(),
    }
    const view = render(<NewConversationPage {...props} inspectCache={{ 'm-1::codex::C:\\Projects::': { result: inspectCatalog, loading: false } }} />)
    expect(screen.getByRole('button', { name: /^模型/ }).textContent).toContain('o4-mini')
    expect(onStart).not.toHaveBeenCalled()
    view.rerender(<NewConversationPage {...props} inspectCache={{ 'm-1::codex::C:\\Projects::': { result: { ...inspectCatalog, models: [] }, loading: false } }} />)
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '使用默认模型' }))
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)
    expect(onStart).not.toHaveBeenCalled()
  })

  it('inserts editable quick-start prompts without auto-sending or claiming built-in mail integration', () => {
    const onStart = vi.fn().mockResolvedValue(true)
    function Harness() {
      const [draft, setDraft] = useState('')
      return (
        <NewConversationPage
          machines={[ownedMachine]}
          sessions={[]}
          projects={[project]}
          projectDetails={details}
          currentUserId="u-1"
          draft={draft}
          onDraftChange={setDraft}
          onLoadProject={vi.fn()}
          inspectCache={{}}
          onEnsureCatalog={vi.fn()}
          onStart={onStart}
          onCreateProject={vi.fn()}
          onOpenMachines={vi.fn()}
          onOpenProject={vi.fn()}
          onOpenHarnesses={vi.fn()}
        />
      )
    }

    const view = render(<Harness />)
    expect(summarizeDirectoryLabel('C:\\Projects\\my-app\\')).toBe('my-app')
    expect(summarizeDirectoryLabel('/srv/repo/')).toBe('repo')
    expect(summarizeDirectoryLabel('C:\\')).toBe('C:\\')
    expect(summarizeDirectoryLabel('/srv/repo', '主仓库')).toBe('主仓库')

    expect(view.container.querySelector('.new-chat-context-meta')).toBeNull()
    const scopeTrigger = screen.getByRole('button', { name: '对话范围 个人对话' })
    const machineTrigger = screen.getByRole('button', { name: '执行机器 开发电脑' })
    const dirTrigger = screen.getByRole('button', { name: '工作区 Projects' })
    const harnessTrigger = screen.getByRole('button', { name: 'Harness Codex CLI' })
    expect(scopeTrigger).toBeTruthy()
    expect(harnessTrigger).toBeTruthy()
    expect(scopeTrigger.getAttribute('title')).toBeNull()
    expect(scopeTrigger.getAttribute('data-tooltip')).toBe('对话范围：个人对话')
    expect(machineTrigger.getAttribute('data-tooltip')).toBe('执行机器：开发电脑')
    expect(harnessTrigger.getAttribute('data-tooltip')).toBe('Harness：Codex CLI')
    expect(scopeTrigger.closest('[data-compact-tier]')?.getAttribute('data-compact-tier')).toBe('secondary')
    expect(machineTrigger.closest('[data-compact-tier]')?.getAttribute('data-compact-tier')).toBe('secondary')
    expect(dirTrigger.closest('[data-compact-tier]')?.getAttribute('data-compact-tier')).toBe('secondary')
    expect(harnessTrigger.closest('[data-compact-tier]')?.getAttribute('data-compact-tier')).toBe('primary')
    expect(machineTrigger.textContent).not.toContain('在线')
    expect(machineTrigger.querySelector('[aria-label="在线"]')).toBeTruthy()
    expect(machineTrigger.querySelector('.composer-machine-icon svg')).toBeTruthy()
    expect(dirTrigger.getAttribute('data-tooltip')).toBe('C:\\Projects')

    fireEvent.click(harnessTrigger)
    const cliOption = screen.getByRole('option', { name: /^Codex CLI/ })
    expect(cliOption.textContent).not.toContain('codex-app-server')
    expect(screen.getByRole('option', { name: /^Pi CLI/ })).toBeTruthy()
    fireEvent.click(cliOption)
    expect(harnessTrigger.textContent).toContain('Codex CLI')

    fireEvent.click(dirTrigger)
    expect(document.querySelector('.choice-picker-header')?.textContent).toBe('工作区')
    expect(screen.getByRole('option', { name: /Projects/ }).getAttribute('data-tooltip')).toBe('C:\\Projects')

    fireEvent.click(screen.getByRole('button', { name: '代码审查' }))
    const textarea = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    expect(textarea.value).toBe('检查最近的代码改动，指出潜在 bug、边界条件遗漏与改进建议')
    expect(textarea.value).not.toContain('未读邮件')
    expect(document.activeElement).toBe(textarea)
    expect(onStart).not.toHaveBeenCalled()
  })

  it('preserves draft text across project/machine/harness changes, reveals multiple bound directories, and starts cleanly', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const cacheKey = 'm-1::codex::C:\\Projects\\repo-a::p-1'
    function Harness() {
      const [draft, setDraft] = useState('检查边界条件')
      return (
        <NewConversationPage
          machines={[ownedMachine]}
          sessions={[]}
          projects={[project]}
          projectDetails={details}
          currentUserId="u-1"
          draft={draft}
          onDraftChange={setDraft}
          onLoadProject={vi.fn()}
          inspectCache={{ [cacheKey]: { result: inspectCatalog, loading: false } }}
          onEnsureCatalog={vi.fn()}
          onStart={onStart}
          onCreateProject={vi.fn()}
          onOpenMachines={vi.fn()}
          onOpenProject={vi.fn()}
          onOpenHarnesses={vi.fn()}
        />
      )
    }

    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: /^对话范围/ }))
    fireEvent.click(screen.getByRole('option', { name: '共享项目' }))
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('检查边界条件')
    expect(screen.getByRole('button', { name: /^工作区 / }).textContent).toContain('仓库 A')

    fireEvent.click(screen.getByRole('button', { name: /^模型/ }))
    fireEvent.click(screen.getByRole('button', { name: '选择模型 o4-mini' }))
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))

    expect(onStart).toHaveBeenCalledWith(
      {
        machineId: 'm-1',
        harnessId: 'codex',
        cwd: 'C:\\Projects\\repo-a',
        title: '检查边界条件',
        projectId: 'p-1',
        modelId: 'o4-mini',
        autoApprove: false,
      },
      { text: '检查边界条件', modelId: 'o4-mini' },
    )
  })

  it('blocks viewer from starting or resuming project sessions and shows sharing warning on project resume', () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const onUploadAsset = vi.fn()
    const onResumeOnly = vi.fn().mockResolvedValue(true)
    const view = render(
      <NewConversationPage
        machines={[ownedMachine]}
        sessions={[]}
        projects={[project, viewerProject]}
        projectDetails={details}
        currentUserId="u-1"
        draft="继续任务"
        onDraftChange={vi.fn()}
        initialProjectId="p-viewer"
        onUploadAsset={onUploadAsset}
        resumeSessionId="native-1"
        resumeTitle="历史对话"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onResumeOnly={onResumeOnly}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.getByText(/只读权限，不可发起或恢复项目会话/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '上传图片或文件' })).toBeNull()
    fireEvent.paste(screen.getByLabelText('新对话消息'), { clipboardData: { files: [new File(['test'], 'test.txt')] } })
    expect(onUploadAsset).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '在项目「只读项目」中继续' }) as HTMLButtonElement).disabled).toBe(true)

    view.rerender(
      <NewConversationPage
        machines={[ownedMachine]}
        sessions={[]}
        projects={[project, viewerProject]}
        projectDetails={details}
        currentUserId="u-1"
        draft="继续任务"
        onDraftChange={vi.fn()}
        initialProjectId="p-1"
        resumeSessionId="native-1"
        resumeTitle="历史对话"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onResumeOnly={onResumeOnly}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.getByText(/在项目「共享项目」中继续，历史将对项目成员可见/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '在项目「共享项目」中继续' })).toBeTruthy()

    view.rerender(
      <NewConversationPage
        machines={[ownedMachine]}
        sessions={[]}
        projects={[project, viewerProject]}
        projectDetails={details}
        currentUserId="u-1"
        draft="继续个人任务"
        onDraftChange={vi.fn()}
        initialProjectId=""
        resumeSessionId="native-1"
        resumeTitle="个人历史"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onResumeOnly={onResumeOnly}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.queryByText(/历史将对项目成员可见/)).toBeNull()
    expect(screen.getByRole('button', { name: '仅恢复连接' })).toBeTruthy()
  })

  it('shows native catalog read failure on succeeded RPC unloaded+error, prioritizes loading, and preserves device refresh entry', () => {
    const onOpenHarnesses = vi.fn()
    const cacheKey = 'm-1::codex::C:\\Projects::'
    const baseProps = {
      machines: [ownedMachine],
      sessions: [],
      projects: [],
      projectDetails: {},
      currentUserId: 'u-1',
      draft: '保留草稿',
      onDraftChange: vi.fn(),
      initialMachineId: 'm-1',
      initialHarnessId: 'codex',
      initialCwd: 'C:\\Projects',
      onLoadProject: vi.fn(),
      onEnsureCatalog: vi.fn(),
      onStart: vi.fn().mockResolvedValue(true),
      onCreateProject: vi.fn(),
      onOpenMachines: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenHarnesses,
    }

    const unloadedErrorCatalog: InspectResult = {
      kind: 'catalog',
      capabilities: { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false },
      catalog: { state: 'unloaded', error: '本地适配器探测失败：CLI 进程异常退出' },
      models: [],
    }

    const view = render(
      <NewConversationPage
        {...baseProps}
        inspectCache={{ [cacheKey]: { result: unloadedErrorCatalog, loading: false, error: null } }}
      />,
    )

    const status = screen.getByRole('status')
    expect(status.textContent).toContain('模型目录读取失败：本地适配器探测失败：CLI 进程异常退出')
    expect(status.textContent).not.toContain('尚未读取')
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('保留草稿')

    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(baseProps.onEnsureCatalog).toHaveBeenLastCalledWith({
      machineId: 'm-1',
      harnessId: 'codex',
      cwd: 'C:\\Projects',
    }, true)

    // Both transport error and native catalog error are shown when both are present
    view.rerender(
      <NewConversationPage
        {...baseProps}
        inspectCache={{ [cacheKey]: { result: unloadedErrorCatalog, loading: false, error: 'RPC 传输超时' } }}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('RPC 传输超时')
    expect(screen.getByRole('status').textContent).toContain('本地适配器探测失败：CLI 进程异常退出')

    // Loading takes priority over both transport and native errors
    view.rerender(
      <NewConversationPage
        {...baseProps}
        inspectCache={{ [cacheKey]: { result: unloadedErrorCatalog, loading: true, error: 'RPC 传输超时' } }}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe('正在读取模型目录…')
    expect(screen.queryByRole('button', { name: '重新读取' })).toBeNull()

    // Truly unloaded without error still displays the unloaded message
    view.rerender(
      <NewConversationPage
        {...baseProps}
        inspectCache={{ [cacheKey]: { result: { ...unloadedErrorCatalog, catalog: { state: 'unloaded' } }, loading: false, error: null } }}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('此 Harness 的模型与原生设置尚未读取。')
  })

  it('shows cached-fallback failure reason on stale+error without losing selected model or draft', () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const onOpenHarnesses = vi.fn()
    const cacheKey = 'm-1::codex::C:\\Projects::'
    const baseProps = {
      machines: [ownedMachine],
      sessions: [],
      projects: [],
      projectDetails: {},
      currentUserId: 'u-1',
      draft: '保留中的草稿内容',
      onDraftChange: vi.fn(),
      initialMachineId: 'm-1',
      initialHarnessId: 'codex',
      initialCwd: 'C:\\Projects',
      initialModelId: 'o4-mini',
      onLoadProject: vi.fn(),
      onEnsureCatalog: vi.fn(),
      onStart,
      onCreateProject: vi.fn(),
      onOpenMachines: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenHarnesses,
    }

    const readyResult: InspectResult = {
      ...inspectCatalog,
      catalog: { state: 'ready', fetchedAt: '2026-11-28T00:00:00Z' },
    }
    const staleErrorResult: InspectResult = {
      ...inspectCatalog,
      catalog: { state: 'stale', fetchedAt: '2026-11-28T00:00:00Z', error: '上游探测超时' },
    }

    const view = render(
      <NewConversationPage
        {...baseProps}
        inspectCache={{ [cacheKey]: { result: readyResult, loading: false, error: null } }}
      />,
    )
    expect(screen.getByRole('button', { name: /^模型/ }).textContent).toContain('o4-mini')

    view.rerender(
      <NewConversationPage
        {...baseProps}
        inspectCache={{ [cacheKey]: { result: staleErrorResult, loading: false, error: null } }}
      />,
    )

    const status = screen.getByRole('status')
    expect(status.textContent).toContain('已保留上次缓存')
    expect(status.textContent).toContain('上游探测超时')
    expect(screen.getByRole('button', { name: '重新读取' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^模型/ }).textContent).toContain('o4-mini')
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('保留中的草稿内容')

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    expect(onStart).toHaveBeenCalledWith(
      {
        machineId: 'm-1',
        harnessId: 'codex',
        cwd: 'C:\\Projects',
        title: '保留中的草稿内容',
        modelId: 'o4-mini',
        autoApprove: false,
      },
      { text: '保留中的草稿内容', modelId: 'o4-mini' },
    )
  })

  it('resets harness when switching machines, clears error when switching directory, and suppresses false model warning while loading', async () => {
    const secondMachine: Machine = {
      ...ownedMachine,
      id: 'm-2',
      name: 'Linux 主机',
      os: 'linux',
      roots: ['/srv/app', '/srv/docs'],
      harnesses: [{ id: 'opencode', name: 'OpenCode', protocol: 'acp', available: true, capabilities }],
    }
    const onStart = vi.fn().mockRejectedValue(new Error('启动失败'))
    const cacheKey = 'm-1::codex::C:\\Projects\\repo-a::p-1'
    render(
      <NewConversationPage
        machines={[ownedMachine, secondMachine]}
        sessions={[]}
        projects={[]}
        projectDetails={{}}
        currentUserId="u-1"
        draft="测试状态"
        onDraftChange={vi.fn()}
        initialMachineId="m-1"
        initialHarnessId="pi"
        initialModelId="pending-model"
        onLoadProject={vi.fn()}
        inspectCache={{ [cacheKey]: { loading: true }, 'm-1::pi::C:\\Projects::': { loading: true } }}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.queryByText(/当前 Harness 尚未确认可使用此模型/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^执行机器/ }))
    fireEvent.click(screen.getByRole('option', { name: /Linux 主机/ }))
    expect(screen.getByRole('button', { name: /^Harness/ }).textContent).toContain('OpenCode CLI')
    expect(screen.queryByText(/所选 Harness 已不可用/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await screen.findByText('启动失败')

    fireEvent.click(screen.getByRole('button', { name: /^工作区 / }))
    fireEvent.click(screen.getByRole('option', { name: /docs/ }))
    expect(screen.queryByText('启动失败')).toBeNull()
  })

  it('applies 3-tier machine-affinity selection and skips agent-less relay nodes or offline machines when a capable online machine exists', () => {
    const relayNode: Machine = {
      ...ownedMachine,
      id: 'm-relay',
      name: '内网 Relay 节点',
      harnesses: [],
    }
    const offlinePreferred: Machine = {
      ...ownedMachine,
      id: 'm-offline',
      name: '离线开发机',
      online: false,
    }
    const capableNode: Machine = {
      ...ownedMachine,
      id: 'm-capable',
      name: '算力节点 B',
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
    }

    // Tier 1: preferred online & capable stays on preferred
    expect(selectCapableMachine({
      machines: [relayNode, capableNode],
      preferredMachineId: 'm-capable',
      harnessId: 'codex',
    })).toMatchObject({ machine: capableNode, routedCrossMachine: false, tier: 1 })

    // Tier 2: preferred is agent-less relay or offline -> falls back to capable online machine
    expect(selectCapableMachine({
      machines: [relayNode, offlinePreferred, capableNode],
      preferredMachineId: 'm-relay',
    })).toMatchObject({ machine: capableNode, routedCrossMachine: true, tier: 2 })

    // NewConversationPage never defaults to an Agent-less Relay Node when a capable online machine exists
    const projectWithRelay: Project = { ...project, id: 'p-relay', defaultMachineId: 'm-relay', defaultHarnessId: 'codex' }
    const relayDetails: Record<string, ProjectDetail> = {
      'p-relay': {
        project: projectWithRelay,
        members: [],
        locations: [
          { id: 'loc-r', projectId: 'p-relay', machineId: 'm-relay', cwd: '/srv/relay', createdAt: '2026-12-01T00:00:00Z' },
          { id: 'loc-c', projectId: 'p-relay', machineId: 'm-capable', cwd: '/srv/capable', createdAt: '2026-12-01T00:00:00Z' },
        ],
      },
    }
    render(
      <NewConversationPage
        machines={[relayNode, offlinePreferred, capableNode]}
        sessions={[]}
        projects={[projectWithRelay]}
        projectDetails={relayDetails}
        currentUserId="u-1"
        draft="开始任务"
        onDraftChange={vi.fn()}
        initialProjectId="p-relay"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={vi.fn()}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: '执行机器 算力节点 B' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Harness Codex CLI' })).toBeTruthy()
  })

  it('replaces standalone Worktree toggle with unified WorkspacePicker supporting main & branch workspaces and passing workspaceId', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const mainWs = {
      id: 'ws_main_1',
      projectId: 'p-1',
      isDefault: true,
      machineId: 'm-1',
      name: '仓库 A',
      kind: 'main' as const,
      path: 'C:\\Projects\\repo-a',
      status: 'ready' as const,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }
    const branchWs = {
      id: 'ws_branch_1',
      projectId: 'p-1',
      machineId: 'm-1',
      name: 'feat-auth',
      kind: 'branch' as const,
      path: 'C:\\Projects\\.aib-workspaces\\ws_branch_1',
      parentWorkspaceId: 'ws_main_1',
      parentWorkspaceName: '仓库 A',
      originPath: 'C:\\Projects\\repo-a',
      branchName: 'ws/feat-auth',
      status: 'ready' as const,
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
    }

    render(
      <NewConversationPage
        machines={[ownedMachine]}
        sessions={[]}
        projects={[project]}
        workspaces={[mainWs, branchWs]}
        projectDetails={details}
        currentUserId="u-1"
        draft="在分支工作区实现特性"
        onDraftChange={vi.fn()}
        initialProjectId="p-1"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    // No standalone Worktree boolean toggle switch anymore
    expect(screen.queryByRole('switch', { name: /Worktree/ })).toBeNull()

    // Select branch workspace from unified WorkspacePicker
    const picker = screen.getByRole('button', { name: '工作区 仓库 A' })
    fireEvent.click(picker)
    expect(screen.getByRole('group', { name: '主工作区' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '分支工作区' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /feat-auth/ }))

    expect(screen.getByRole('button', { name: '工作区 feat-auth' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p-1',
        workspaceId: 'ws_branch_1',
        cwd: 'C:\\Projects\\.aib-workspaces\\ws_branch_1',
      }),
      expect.objectContaining({ text: '在分支工作区实现特性' }),
    ))
    expect(onStart.mock.calls[0]?.[0]?.worktree).toBeUndefined()
  })

  it.each(['shared', 'owned'])('uses a workspace on a %s machine without exposing a parent or adding a checkout', async (scope) => {
    const targetProject: Project = { ...project, myRole: scope === 'shared' ? 'editor' : 'owner' }
    const machine = { ...ownedMachine, ownerId: scope === 'shared' ? 'u-2' : 'u-1' }
    const ws = {
      id: 'ws_replica', machineId: machine.id, projectId: project.id, name: '远程副本', isDefault: true,
      kind: 'main' as const, status: 'ready' as const, path: 'C:\\Projects\\.forkself\\projects\\p-1\\workspaces\\ws_replica',
      createdAt: project.createdAt, updatedAt: project.updatedAt,
    }
    const onStart = vi.fn().mockResolvedValue(true)
    const onEnsureCatalog = vi.fn()
    const onLoadWorkspaces = vi.fn().mockResolvedValue(undefined)
    const props = {
      machines: [machine], sessions: [], projects: [targetProject], currentUserId: 'u-1', initialProjectId: targetProject.id,
      projectDetails: { [project.id]: { project: targetProject, members: [], locations: [] } },
      draft: '检查现有文件', onDraftChange: vi.fn(), inspectCache: {}, onLoadProject: vi.fn(), onLoadWorkspaces,
      onEnsureCatalog, onStart, onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenMachines: vi.fn(), onOpenHarnesses: vi.fn(),
    }
    const view = render(<NewConversationPage {...props} />)
    expect(onLoadWorkspaces).toHaveBeenCalledWith({ projectId: project.id })
    expect(onEnsureCatalog).not.toHaveBeenCalled()
    view.rerender(<NewConversationPage {...props} workspaces={[ws]} />)
    await waitFor(() => expect(onEnsureCatalog).toHaveBeenCalledWith(expect.objectContaining({ cwd: ws.path })))
    fireEvent.click(screen.getByRole('button', { name: '工作区 远程副本' }))
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.click(screen.getByRole('option', { name: /远程副本/ }))
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: machine.id, workspaceId: ws.id, cwd: ws.path }),
      expect.objectContaining({ text: '检查现有文件' }),
    ))
    expect(onLoadWorkspaces).toHaveBeenCalledTimes(1)
  })

  it('allows starting a conversation on an owned machine for a repo-only project with zero bound locations', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const zeroLocProject: Project = {
      ...project,
      id: 'p-zero',
      name: '零目录绑定项目',
      myRole: 'owner',
      repoManifest: {
        primaryRemoteUrl: 'https://git.example.test/org/zero-bind.git',
        defaultBranch: 'main',
      },
    }
    const zeroLocDetails: Record<string, ProjectDetail> = {
      'p-zero': {
        project: zeroLocProject,
        members: [],
        locations: [],
      },
    }

    render(
      <NewConversationPage
        machines={[ownedMachine]}
        sessions={[]}
        projects={[zeroLocProject]}
        projectDetails={zeroLocDetails}
        currentUserId="u-1"
        draft="直接拉取仓库并开始工作"
        onDraftChange={vi.fn()}
        initialProjectId="p-zero"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: `执行机器 ${ownedMachine.name}` })).toBeTruthy()
    expect(screen.getByRole('button', { name: /工作区 默认工作目录（自动检出）/ })).toBeTruthy()
    expect(screen.queryByRole('switch', { name: /Worktree/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p-zero',
        machineId: ownedMachine.id,
        cwd: 'C:\\Projects\\.aib-workspaces\\projects\\p-zero',
      }),
      expect.objectContaining({ text: '直接拉取仓库并开始工作' }),
    ))
    expect(onStart.mock.calls[0]?.[0]?.worktree).toBeUndefined()
  })

  it('follows project defaultAutoApprove, hides switch for harnesses without permissions, and passes autoApprove on start', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const autoProject: Project = {
      ...project,
      id: 'p-auto',
      name: '自动放行项目',
      defaultAutoApprove: true,
    }
    const autoDetails: Record<string, ProjectDetail> = {
      'p-auto': {
        project: autoProject,
        members: [],
        locations: [{ id: 'loc-auto', projectId: 'p-auto', machineId: ownedMachine.id, cwd: 'C:\\Projects', createdAt: '2026-11-28T00:00:00Z' }],
      },
    }
    const machineWithPi: Machine = {
      ...ownedMachine,
      harnesses: [
        ownedMachine.harnesses[0],
        {
          id: 'pi',
          name: 'Pi RPC',
          protocol: 'pi-rpc',
          available: true,
          capabilities: { prompt: true, interrupt: true, permissions: false, resume: false, steer: false, inspect: false },
        },
      ],
    }

    const view = render(
      <NewConversationPage
        machines={[machineWithPi]}
        sessions={[]}
        projects={[autoProject]}
        projectDetails={autoDetails}
        currentUserId="u-1"
        draft="自动放行任务"
        onDraftChange={vi.fn()}
        initialProjectId="p-auto"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    const toggle = screen.getByRole('switch', { name: '跳过审批' }) as HTMLButtonElement
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.getAttribute('data-tooltip')).toContain('任意桌面应用')

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p-auto', autoApprove: true }),
      expect.objectContaining({ text: '自动放行任务', autoApprove: true }),
    ))

    // Manually disabling the switch on a project with defaultAutoApprove: true MUST explicitly send autoApprove: false
    onStart.mockClear()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p-auto', autoApprove: false }),
      expect.objectContaining({ text: '自动放行任务' }),
    ))

    // Resume-only with disabled switch also explicitly sends autoApprove: false
    const onResumeOnly = vi.fn().mockResolvedValue(true)
    view.rerender(
      <NewConversationPage
        machines={[machineWithPi]}
        sessions={[]}
        projects={[autoProject]}
        projectDetails={autoDetails}
        currentUserId="u-1"
        draft="自动放行任务"
        onDraftChange={vi.fn()}
        initialProjectId="p-auto"
        resumeSessionId="native-1"
        resumeTitle="历史对话"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onResumeOnly={onResumeOnly}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /在项目「自动放行项目」中继续/ }))
    await waitFor(() => expect(onResumeOnly).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p-auto', resumeSessionId: 'native-1', autoApprove: false }),
    ))

    // Switching to harness without permissions capability hides the switch
    fireEvent.click(screen.getByRole('button', { name: /^Harness / }))
    fireEvent.click(screen.getByRole('option', { name: 'Pi RPC' }))
    expect(screen.queryByRole('switch', { name: '跳过审批' })).toBeNull()
    view.unmount()
  })

  it('hides personal project sentinel from project options and auto-ensures personal default workspace on online machine', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const personalSentinel: Project = { ...project, id: 'personal', name: '个人项目', isPersonal: true }
    const ensuredWs = {
      id: 'ws_personal_default',
      projectId: '',
      isPersonal: true,
      isDefault: true,
      machineId: ownedMachine.id,
      name: '个人默认工作区',
      kind: 'main' as const,
      path: 'C:\\Projects',
      status: 'ready' as const,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }
    const onEnsurePersonalWorkspace = vi.fn().mockResolvedValue(ensuredWs)

    render(
      <NewConversationPage
        machines={[ownedMachine]}
        sessions={[]}
        projects={[personalSentinel, project]}
        projectDetails={details}
        currentUserId="u-1"
        draft="个人空间任务"
        onDraftChange={vi.fn()}
        onLoadProject={vi.fn()}
        onEnsurePersonalWorkspace={onEnsurePersonalWorkspace}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    // Personal project sentinel never appears in scope picker
    fireEvent.click(screen.getByRole('button', { name: /^对话范围/ }))
    expect(screen.queryByRole('option', { name: '个人项目' })).toBeNull()
    expect(screen.getByRole('option', { name: '个人对话' })).toBeTruthy()
    expect(screen.getByRole('option', { name: '共享项目' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })

    // Personal default workspace is automatically ensured and selected
    await waitFor(() => expect(onEnsurePersonalWorkspace).toHaveBeenCalledWith(ownedMachine.id))
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区 个人默认工作区' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: ownedMachine.id,
        workspaceId: 'ws_personal_default',
        cwd: 'C:\\Projects',
      }),
      expect.objectContaining({ text: '个人空间任务' }),
    ))
  })
})
