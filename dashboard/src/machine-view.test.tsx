import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { MachineView } from './machine-view'
import { HarnessesView } from './management-views'
import type { InspectInput, InspectResult, Machine, Operation, Project, ProjectDetail } from './types'
import type { Resource } from './workspace-state'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const machine: Machine = { id: 'm', ownerId: 'owner', name: '远程电脑', os: 'linux', arch: 'amd64', version: '1', instanceId: 'instance', capacity: 3, roots: ['/owner/private', '/aggregate/other-project'], harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }], lastSeen: '2026-11-28T00:00:00Z', online: true, revoked: false }
const project: Project = { id: 'p', name: '协作项目', ownerId: 'owner', myRole: 'editor', createdAt: machine.lastSeen, updatedAt: machine.lastSeen }
const unboundProject: Project = { id: 'p-unbound', name: '其他机器项目', ownerId: 'owner', myRole: 'owner', createdAt: machine.lastSeen, updatedAt: machine.lastSeen }
const detail: ProjectDetail = { project, members: [], locations: [{ id: 'loc', projectId: 'p', machineId: 'm', cwd: '/project/allowed', createdAt: machine.lastSeen }, { id: 'loc-2', projectId: 'p', machineId: 'm', cwd: '/project/second', createdAt: machine.lastSeen }] }
const unboundDetail: ProjectDetail = { project: unboundProject, members: [], locations: [{ id: 'loc-other', projectId: 'p-unbound', machineId: 'other-machine', cwd: '/other', createdAt: machine.lastSeen }] }

function setup({ userId = 'owner', initial = { kind: 'machine', machineId: 'm', section: 'harnesses' } as Extract<Resource, { kind: 'machine' }>, role = 'editor', knownProject = true, hasLegacyCredential = false, selectedMachine = machine as Machine | undefined, extraProjects = [] as Project[], extraDetails = {} as Record<string, ProjectDetail> } = {}) {
  const currentProject = { ...project, myRole: role as Project['myRole'] }
  const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput) => ({ kind: input.kind, capabilities: { models: false, skills: false, commands: false, modelSelection: false, nativeSessions: false, nativeHistory: false }, nativeSessions: [] }))
  const onStartChat = vi.fn(), onNavigate = vi.fn(), onBack = vi.fn(), onSettings = vi.fn()
  const onLoadProject = vi.fn()
  function Harness() {
    const [resource, setResource] = useState(initial)
    return (
      <MachineView
        hasLegacyCredential={hasLegacyCredential}
        machine={selectedMachine}
        resource={resource}
        projects={knownProject ? [currentProject, ...extraProjects] : extraProjects}
        projectDetails={{ p: { ...detail, project: currentProject }, ...extraDetails }}
        sessions={[]}
        currentUserId={userId}
        onLoadProject={onLoadProject}
        onInspect={onInspect}
        onStartChat={onStartChat}
        onOpenProject={vi.fn()}
        onOpenSession={vi.fn()}
        onNavigate={(next) => { onNavigate(next); setResource(next) }}
        onBack={onBack}
        onSettings={onSettings}
      />
    )
  }
  render(<Harness />)
  return { onInspect, onStartChat, onNavigate, onBack, onSettings, onLoadProject }
}

describe('machine detail scope and contextual left navigation', () => {
  it('resumes only the unfinished initial history read after a same-scope pause, while retaining the completed catalog', async () => {
    const caps = { models: false, skills: false, commands: false, modelSelection: false, nativeSessions: true, nativeHistory: false }
    let resolveHistory!: (value: InspectResult) => void
    let reads = 0
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput): Promise<InspectResult> => {
      if (input.kind === 'catalog') return { kind: input.kind, capabilities: caps }
      if (++reads === 1) return new Promise(done => { resolveHistory = done })
      return { kind: input.kind, capabilities: caps, nativeSessions: [{ id: 'ready', title: '重试完成的历史', cwd: input.cwd }] }
    })
    const props = { embedded: true, machines: [machine], projects: [], projectDetails: {}, initialMachineId: 'm', initialCwd: '/owner/private', initialHarnessId: 'codex', onInspect, onLoadProject: vi.fn(), onStartChat: vi.fn() }
    const view = render(<HarnessesView {...props} active />)
    await waitFor(() => expect(onInspect).toHaveBeenCalledTimes(2))
    view.rerender(<HarnessesView {...props} active={false} />)
    await act(async () => resolveHistory({ kind: 'native_sessions', capabilities: caps, nativeSessions: [{ id: 'late', title: '被取消请求的迟到历史', cwd: '/owner/private' }] }))
    expect(screen.queryByText('被取消请求的迟到历史')).toBeNull()
    view.rerender(<HarnessesView {...props} active />)
    await screen.findByText('重试完成的历史')
    expect(onInspect.mock.calls.filter(([, , input]) => input.kind === 'catalog')).toHaveLength(1)
    expect(onInspect.mock.calls.filter(([, , input]) => input.kind === 'native_sessions')).toHaveLength(2)
  })
  it('retains successful native pages and the current preview through Details without re-querying or continuing hidden pagination', async () => {
    const nativeCaps = { models: false, skills: false, commands: false, modelSelection: false, nativeSessions: true, nativeHistory: true }
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput): Promise<InspectResult> => input.kind === 'native_session'
      ? { kind: input.kind, capabilities: nativeCaps, nativeSession: { id: 'two', title: '第二页线程', cwd: '/owner/private', messages: [{ role: 'assistant', text: '保留成功预览内容' }] } }
      : input.kind === 'native_sessions' ? { kind: input.kind, capabilities: nativeCaps, nativeSessions: [{ id: input.cursor ? 'two' : 'one', title: input.cursor ? '第二页线程' : '第一页线程', cwd: '/owner/private' }], nextCursor: input.cursor ? 'page-three' : 'page-two' }
        : { kind: input.kind, capabilities: nativeCaps })
    function View() {
      const [resource, setResource] = useState<Extract<Resource, { kind: 'machine' }>>({ kind: 'machine', machineId: 'm', section: 'harnesses' })
      return <MachineView machine={machine} resource={resource} projects={[]} projectDetails={{}} sessions={[]} currentUserId="owner" onLoadProject={vi.fn()} onInspect={onInspect} onStartChat={vi.fn()} onOpenProject={vi.fn()} onOpenSession={vi.fn()} onNavigate={setResource} onBack={vi.fn()} onSettings={vi.fn()} />
    }
    render(<View />)
    await screen.findByText('第一页线程')
    fireEvent.click(screen.getByRole('button', { name: '加载更多记录' }))
    await screen.findByText('第二页线程')
    fireEvent.click(screen.getAllByRole('button', { name: '预览' })[1])
    await screen.findByText('保留成功预览内容')
    expect(onInspect).toHaveBeenCalledTimes(4)
    fireEvent.click(screen.getByRole('tab', { name: '详情' }))
    expect(within(screen.getByRole('tabpanel', { name: '详情' })).queryByRole('button', { name: '预览' })).toBeNull()
    expect(onInspect).toHaveBeenCalledTimes(4)
    fireEvent.click(screen.getByText('加载更多记录', { selector: 'button' }))
    expect(onInspect).toHaveBeenCalledTimes(4)
    fireEvent.click(screen.getByRole('tab', { name: 'Harness' }))
    expect(screen.getByText('保留成功预览内容')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '预览' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: '加载更多记录' })).toBeTruthy()
    expect(onInspect).toHaveBeenCalledTimes(4)
  })

  it('clears cached history on an inactive directory scope change without fetching, and ignores a paused initial response', async () => {
    const caps = { models: false, skills: false, commands: false, modelSelection: false, nativeSessions: true, nativeHistory: false }
    let resolveInitial!: (value: InspectResult) => void
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput): Promise<InspectResult> => {
      if (input.kind === 'catalog') return { kind: input.kind, capabilities: caps }
      if (input.cwd === '/owner/private') return new Promise(done => { resolveInitial = done })
      return { kind: input.kind, capabilities: caps, nativeSessions: [{ id: 'new', title: '新目录线程', cwd: input.cwd }] }
    })
    const props = { embedded: true, hideContextControls: true, machines: [machine], projects: [], projectDetails: {}, currentUserId: 'owner', initialMachineId: 'm', initialHarnessId: 'codex', onLoadProject: vi.fn(), onInspect, onStartChat: vi.fn() }
    const view = render(<HarnessesView {...props} active initialCwd="/owner/private" />)
    await waitFor(() => expect(onInspect).toHaveBeenCalledTimes(2))
    view.rerender(<HarnessesView {...props} active={false} initialCwd="/owner/private/other" />)
    await act(async () => resolveInitial({ kind: 'native_sessions', capabilities: caps, nativeSessions: [{ id: 'old', title: '迟到的旧目录线程', cwd: '/owner/private' }] }))
    expect(onInspect).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('迟到的旧目录线程')).toBeNull()
    view.rerender(<HarnessesView {...props} active initialCwd="/owner/private/other" />)
    await screen.findByText('新目录线程')
    expect(onInspect.mock.calls.slice(2).every(([, , input]) => input.cwd === '/owner/private/other')).toBe(true)
    const calls = onInspect.mock.calls.length
    view.rerender(<HarnessesView {...props} active={false} initialCwd="/owner/private" />)
    expect(screen.queryByText('新目录线程')).toBeNull()
    expect(onInspect).toHaveBeenCalledTimes(calls)
  })
  it('defaults to Details without mounting Harness or querying Native, keeps header minimal and supports tab keyboard navigation', async () => {
    const current = setup({ initial: { kind: 'machine', machineId: 'm' }, selectedMachine: { ...machine, description: '专用构建机' } })
    const panel = screen.getByRole('tabpanel', { name: '详情' })
    expect(within(panel).getByText('linux')).toBeTruthy()
    expect(within(panel).getByText('amd64')).toBeTruthy()
    expect(within(panel).getByText('专用构建机')).toBeTruthy()
    expect(document.querySelector('.machine-page-header')?.textContent).not.toMatch(/linux|amd64|专用构建机/)
    expect(screen.queryByRole('button', { name: 'Codex CLI 能力与历史' })).toBeNull()
    expect(current.onInspect).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('tab', { name: '详情' }), { key: 'ArrowRight' })
    await waitFor(() => expect(current.onInspect).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('tabpanel', { name: 'Harness' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Harness' }))
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Harness' }), { key: 'End' })
    expect(screen.getByRole('tabpanel', { name: '会话' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('tab', { name: '会话' }), { key: 'Home' })
    expect(screen.getByRole('tabpanel', { name: '详情' })).toBeTruthy()
    expect(current.onInspect).toHaveBeenCalledTimes(2)
  })
  it('keeps owner inventory visible without configured roots while preventing inspect and execution', () => {
    const current = setup({ selectedMachine: { ...machine, roots: [] } })
    expect(screen.getByRole('button', { name: 'Codex CLI 能力与历史' })).toBeTruthy()
    expect(screen.getByText('当前机器未配置可用根目录。')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^资源范围/ })).toBeTruthy()
    expect(current.onInspect).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: '新建对话' }).every(button => (button as HTMLButtonElement).disabled)).toBe(true)
  })

  it.each(['directories', 'sessions'] as const)('maps legacy %s links to the corresponding panel without losing scope or mounting HarnessesView', async (section) => {
    const current = setup({ initial: { kind: 'machine', machineId: 'm', projectId: 'p', cwd: '/project/second', harnessId: 'codex', section } })
    const label = section === 'directories' ? '工作目录' : '会话'
    expect(screen.getByRole('tabpanel', { name: label })).toBeTruthy()
    expect(screen.getByRole('tab', { name: label }).getAttribute('aria-selected')).toBe('true')
    expect(current.onInspect).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Codex CLI 能力与历史' })).toBeNull()
    expect(screen.getByRole('button', { name: /^资源范围/ }).textContent).toContain(project.name)
    expect(screen.queryByRole('button', { name: /^工作目录 / })).toBeNull()
    fireEvent.click(within(document.querySelector('.machine-page-actions') as HTMLElement).getByRole('button', { name: '新建对话' }))
    expect(current.onStartChat).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p', cwd: '/project/second', harnessId: 'codex' }))

  })

  it('keeps a single selected Harness query owner while its accordion is collapsed, re-expanded and heartbeat-cloned', async () => {
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput) => ({ kind: input.kind, capabilities: { models: false, skills: false, commands: false, modelSelection: false, nativeSessions: false, nativeHistory: false }, nativeSessions: [] }))
    const props = { resource: { kind: 'machine' as const, machineId: 'm', section: 'harnesses' as const }, projects: [], projectDetails: {}, sessions: [], currentUserId: 'owner', onLoadProject: vi.fn(), onInspect, onStartChat: vi.fn(), onOpenProject: vi.fn(), onOpenSession: vi.fn(), onNavigate: vi.fn(), onBack: vi.fn(), onSettings: vi.fn() }
    const node: Machine = { ...machine, harnesses: [...machine.harnesses, { ...machine.harnesses[0], id: 'pi', name: 'Pi', protocol: 'pi-rpc' }] }
    const view = render(<MachineView {...props} machine={node} />)
    await waitFor(() => expect(onInspect).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Codex CLI 能力与历史' }))
    view.rerender(<MachineView {...props} machine={{ ...node, harnesses: node.harnesses.map(harness => ({ ...harness })), lastSeen: 'new-heartbeat' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Codex CLI 能力与历史' }))
    expect(onInspect).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Pi CLI 能力与历史' }))
    await waitFor(() => expect(onInspect).toHaveBeenCalledTimes(4))
    expect(onInspect.mock.calls.slice(2).every(([, harness]) => harness === 'pi')).toBe(true)
  })
  it('retains an owned session subdirectory instead of silently inspecting its configured root', async () => {
    const current = setup({ initial: { kind: 'machine', machineId: 'm', section: 'harnesses', cwd: '/owner/private/repository' } })
    await waitFor(() => expect(current.onInspect).toHaveBeenCalled())
    expect(current.onInspect.mock.calls.every(([, , input]) => input.cwd === '/owner/private/repository')).toBe(true)
    expect(screen.queryByRole('button', { name: /^工作目录 / })).toBeNull()
    fireEvent.click(within(document.querySelector('.machine-page-actions') as HTMLElement).getByRole('button', { name: '新建对话' }))
    expect(current.onStartChat).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'm', cwd: '/owner/private/repository' }))
  })

  it('shows status badge, direct machine management button, unified scope picker and four keyboard-accessible machine panels', async () => {
    const current = setup({ extraProjects: [unboundProject], extraDetails: { 'p-unbound': unboundDetail } })
    await waitFor(() => expect(current.onInspect).toHaveBeenCalled())
    const header = document.querySelector('.machine-page-header') as HTMLElement
    expect(within(header).getByText('在线')).toBeTruthy()
    fireEvent.click(within(header).getByRole('button', { name: '机器管理' }))
    expect(current.onSettings).toHaveBeenCalledOnce()
    expect(screen.getByRole('tablist', { name: '机器视图' })).toBeTruthy()
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
    expect(screen.getAllByRole('tab')).toHaveLength(4)
    expect(screen.getByRole('region', { name: `${machine.name} · 机器详情` })).toBeTruthy()
    expect(screen.getAllByRole('heading', { name: machine.name })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /^执行机器/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Harness / })).toBeNull()
    expect(screen.getByRole('button', { name: /^资源范围/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^资源范围/ }))
    expect(screen.getByRole('option', { name: /协作项目/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /其他机器项目/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '工作目录' }))
    expect(screen.getByRole('tabpanel', { name: '工作目录' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^资源范围/ })).toBeTruthy()
    expect(current.onInspect).toHaveBeenCalledTimes(2)
    expect(screen.getByText('/owner/private', { selector: '.mono' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))
    expect(current.onBack).toHaveBeenCalledOnce()
  })

  it('requires project selection for a shared machine directly in scope picker and blocks legacy mode from owner actions', async () => {
    const current = setup({ userId: 'editor' })
    expect(screen.getByText('请在上方「资源范围」中选择项目，查看这台共享机器的资源。')).toBeTruthy()
    expect(current.onInspect).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '新建对话' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /^资源范围/ }))
    fireEvent.click(screen.getByRole('option', { name: /协作项目/ }))
    await waitFor(() => expect(current.onInspect).toHaveBeenCalled())
    expect(current.onInspect.mock.calls.every(([, , input]) => input.projectId === 'p' && input.cwd === '/project/allowed')).toBe(true)

    fireEvent.click(screen.getByRole('tab', { name: '工作目录' }))
    expect(screen.queryByText('/owner/private')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: '新建对话' })[0])
    expect(current.onStartChat).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'm', projectId: 'p', cwd: '/project/allowed' }))

    setup({ userId: 'owner', hasLegacyCredential: true, initial: { kind: 'machine', machineId: 'm', section: 'details' } })
    expect(screen.queryByRole('button', { name: '机器管理' })).toBeNull()
  })

  it.each(['viewer', 'unknown'])('keeps %s project context read-only without changing scope', async (role) => {
    const current = setup({ userId: 'member', role: role === 'viewer' ? 'viewer' : 'editor', knownProject: role !== 'unknown', initial: { kind: 'machine', machineId: 'm', section: 'harnesses', projectId: 'p' } })
    expect(screen.getAllByRole('button', { name: '新建对话' }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true)
    expect(current.onStartChat).not.toHaveBeenCalled()
    if (role === 'unknown') expect(current.onInspect).not.toHaveBeenCalled()
    else await waitFor(() => expect(current.onInspect).toHaveBeenCalled())
  })

  it('keeps an invalid project directory unavailable instead of falling back to another binding', () => {
    const current = setup({ initial: { kind: 'machine', machineId: 'm', section: 'harnesses', projectId: 'p', cwd: '/no-longer-authorized' } })
    expect(screen.getByText('当前项目未授权这台机器上的所选目录。')).toBeTruthy()
    expect(current.onInspect).not.toHaveBeenCalled()
    expect(current.onStartChat).not.toHaveBeenCalled()
  })

  it('preserves a second project binding across panels with unified scope picker', async () => {
    const current = setup({ userId: 'editor', initial: { kind: 'machine', machineId: 'm', section: 'harnesses', projectId: 'p', cwd: '/project/second', harnessId: 'codex', modelId: 'gpt-5' } })
    await waitFor(() => expect(current.onInspect).toHaveBeenCalled())
    expect(current.onInspect.mock.calls.every(([, , input]) => input.cwd === '/project/second')).toBe(true)

    fireEvent.click(screen.getByRole('tab', { name: '工作目录' }))
    fireEvent.click(screen.getAllByRole('button', { name: '新建对话' })[0])
    expect(current.onStartChat).toHaveBeenLastCalledWith(expect.objectContaining({ machineId: 'm', projectId: 'p', cwd: '/project/second', harnessId: 'codex', modelId: 'gpt-5' }))

    fireEvent.click(screen.getByRole('tab', { name: 'Harness' }))
    const harnessRegion = screen.getByRole('tabpanel', { name: 'Harness' })
    expect(within(harnessRegion).getByRole('button', { name: /^资源范围/ })).toBeTruthy()
    expect(within(harnessRegion).queryByRole('button', { name: /^工作目录 / })).toBeNull()
    fireEvent.click(within(document.querySelector('.machine-page-actions') as HTMLElement).getByRole('button', { name: '新建对话' }))
    expect(current.onStartChat).toHaveBeenLastCalledWith(expect.objectContaining({ machineId: 'm', projectId: 'p', cwd: '/project/second', harnessId: 'codex', modelId: 'gpt-5' }))
    fireEvent.click(screen.getByRole('tab', { name: '会话' }))
    fireEvent.click(screen.getAllByRole('button', { name: '新建对话' })[0])
    expect(screen.getByRole('button', { name: /^资源范围/ }).textContent).toContain(project.name)
    expect(current.onStartChat).toHaveBeenLastCalledWith(expect.objectContaining({ machineId: 'm', projectId: 'p', cwd: '/project/second', harnessId: 'codex', modelId: 'gpt-5' }))
  })

  it.each(['module', 'tab'])('cancels an owned refresh and suppresses late results when leaving its %s, then returns with cached reads only', async (leave) => {
    let resolveForce!: (result: InspectResult) => void
    const onCancelInspect = vi.fn(async () => true)
    const inspectCaps = { models: true, skills: false, commands: false, modelSelection: true, nativeSessions: false, nativeHistory: false }
    const onInspect = vi.fn(async (_machine: string, _harness: string, input: InspectInput, _signal?: AbortSignal, onCreated?: (op: Operation) => void): Promise<InspectResult> => {
      if (input.forceRefresh) {
        onCreated?.({ id: 'op-force-1', machineId: 'm', harnessId: 'codex', kind: 'catalog', status: 'pending', createdAt: 'now', expiresAt: 'later' })
        return new Promise<InspectResult>((res) => { resolveForce = res })
      }
      return { kind: input.kind, capabilities: inspectCaps, catalog: { state: 'ready', modelId: 'initial' }, models: [{ id: 'initial', name: 'Initial Model', isDefault: true }] }
    })

    const configurableMachine: Machine = { ...machine, sessionConfig: true }
    const baseProps = {
      machine: configurableMachine,
      resource: { kind: 'machine', machineId: 'm', section: 'harnesses' } as const,
      projects: [],
      projectDetails: {},
      sessions: [],
      currentUserId: 'owner',
      onLoadProject: vi.fn(),
      onInspect,
      onCancelInspect,
      onStartChat: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenSession: vi.fn(),
      onNavigate: vi.fn(),
      onBack: vi.fn(),
      onSettings: vi.fn(),
    }

    const view = render(<MachineView {...baseProps} active />)
    await screen.findByRole('button', { name: '模型 Initial Model' })
    const initialCalls = onInspect.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: '刷新模型与设置' }))
    await screen.findByRole('button', { name: '取消读取' })

    // Leaving Devices module sets active={false}: must cancel force op and suppress late result
    view.rerender(<MachineView {...baseProps} active={leave !== 'module'} resource={leave === 'tab' ? { ...baseProps.resource, section: 'details' } : baseProps.resource} />)
    await waitFor(() => expect(onCancelInspect).toHaveBeenCalledWith('op-force-1'))

    await act(async () => {
      resolveForce({ kind: 'catalog', capabilities: inspectCaps, catalog: { state: 'ready', modelId: 'stale' }, models: [{ id: 'stale', name: 'Stale Model', isDefault: true }] })
    })
    expect(screen.queryByRole('button', { name: /Stale Model/ })).toBeNull()

    // Returning to Devices sets active={true}: must not issue additional inspect warm-ups
    const callsBeforeReturn = onInspect.mock.calls.length
    expect(callsBeforeReturn).toBe(initialCalls + 1)
    view.rerender(<MachineView {...baseProps} active />)
    expect(onInspect.mock.calls.length).toBe(callsBeforeReturn)
    expect(onInspect.mock.calls.filter(([, , input]) => input.forceRefresh)).toHaveLength(1)
  })
})
