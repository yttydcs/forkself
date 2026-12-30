import { useCallback, useMemo } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import type { Machine, MessageReference, Project, ResourceActivityData, Session } from '@/types'
import type { PreviewSession } from '@/preview-session-contract'
import type { DeviceProfile } from '@/device-resource-contract'
import type { RemoteSession as ExternalSession } from '@/remote-contract'
import type { PrimarySection } from '@/primary-navigation'
import type { DriveFocusTarget } from '@/memory-workspace'
import type { ScriptsFocusTarget } from '@/scripts-workspace'
import type { DeviceResource } from '@/machine-view'
import type { NewConversationSnapshot } from '@/new-conversation'
import { buildRemoteWindowUrl } from '@/remote-navigation'
import { errorMessage } from '@/use-platform'
import { useToast } from '@/toast'
import {
  activeWorkspace,
  attachmentPaneLimit,
  computeClosedWorkspace,
  findMemoryView,
  findCaseView,
  findPreviewSessionView,
  findProjectHomeView,
  findProjectView,
  findRemoteView,
  findScriptRunView,
  findSessionView,
  findTableView,
  findWorkView,
  focusView,
  focusedSessionId,
  hasExplicitNewContext,
  isWorkView,
  openAttachmentPane,
  openWebsitePane,
  openOrFocusWorkView,
  openResource,
  panesOf,
  remoteResourceKey,
  replacePaneResource,
  resolveMachineSection,
  workspaceOpenLimit,
} from '@/workspace-state'
import type { OpenPlacement, Pane, PendingLayoutClose, RemoteResource, Resource, WorkspaceState } from '@/workspace-state'
import type { ModalView, PlatformRefreshFn, ShellOpenPlacement } from './types'

type ToastLike = {
  success: (message: string) => void
  info: (message: string) => void
  warning: (message: string) => void
  error: (message: string) => void
}

export type UseShellNavigationParams = {
  api: PlatformApi
  isPopoutMode: boolean
  nodeTargetVersion: string
  machines: readonly Machine[]
  allSessions: readonly Session[]
  previewSessions?: readonly PreviewSession[]
  projects: readonly Project[]
  remoteDevices: readonly DeviceProfile[]
  remoteSessions: readonly ExternalSession[]
  scriptRunTitles: Record<string, string>
  setScriptRunTitles: Dispatch<SetStateAction<Record<string, string>>>
  tablePaneTitles: Record<string, string>
  setTablePaneTitles: Dispatch<SetStateAction<Record<string, string>>>
  memoryPaneTitles: Record<string, string>
  setMemoryPaneTitles: Dispatch<SetStateAction<Record<string, string>>>
  pendingLayoutClose: PendingLayoutClose | null
  setPendingLayoutClose: Dispatch<SetStateAction<PendingLayoutClose | null>>
  setPendingAccountAction: Dispatch<SetStateAction<'logout' | 'connect' | null>>
  setView: Dispatch<SetStateAction<ModalView>>
  setMachineId: Dispatch<SetStateAction<string | null>>
  setBusy: Dispatch<SetStateAction<boolean>>
  setMobileRail: Dispatch<SetStateAction<boolean>>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  setScriptsFocusTarget: Dispatch<SetStateAction<ScriptsFocusTarget | null>>
  setDriveFocusTarget: Dispatch<SetStateAction<DriveFocusTarget | null>>
  workspaceRef: MutableRefObject<WorkspaceState>
  submittingPaneLocksRef: MutableRefObject<Set<string>>
  newDraftsRef: MutableRefObject<Record<string, string>>
  unsavedWorkRef: MutableRefObject<boolean>
  authorizedRemote: (resource: RemoteResource) => boolean
  startRemote: (
    device: DeviceProfile,
    kind: 'ssh' | 'kubernetes_exec' | 'kubernetes_logs',
    target?: ExternalSession['target'],
  ) => Promise<ExternalSession>
  deleteRemoteSession: (session: ExternalSession) => Promise<void>
  cleanupRemovedPanes: (paneIds: readonly string[]) => void
  refreshPlatform: PlatformRefreshFn
  refreshProjects: () => Promise<void>
  open: (resource: Resource, placement?: OpenPlacement) => void | false
  selectSection: (next: PrimarySection) => void
  exitPopoutToWorkspace: (sessionId?: string) => void
  toast: ToastLike
}

export function useShellNavigation({
  api,
  isPopoutMode,
  nodeTargetVersion,
  machines,
  allSessions,
  previewSessions = [],
  projects,
  remoteDevices,
  remoteSessions,
  scriptRunTitles,
  setScriptRunTitles,
  tablePaneTitles,
  setTablePaneTitles,
  memoryPaneTitles,
  setMemoryPaneTitles,
  pendingLayoutClose,
  setPendingLayoutClose,
  setPendingAccountAction,
  setView,
  setMachineId,
  setBusy,
  setMobileRail,
  setWorkspace,
  setScriptsFocusTarget,
  setDriveFocusTarget,
  workspaceRef,
  submittingPaneLocksRef,
  newDraftsRef,
  unsavedWorkRef,
  authorizedRemote,
  startRemote,
  deleteRemoteSession,
  cleanupRemovedPanes,
  refreshPlatform,
  refreshProjects,
  open,
  selectSection,
  exitPopoutToWorkspace,
  toast,
}: UseShellNavigationParams) {
  const handleUpdateMachine = useCallback(async (machine: Machine) => {
    try {
      const res = await api.updateMachine(machine.id, nodeTargetVersion ? { version: nodeTargetVersion } : {})
      const target = res.version || nodeTargetVersion
      toast.success(`已向「${machine.name}」下发更新任务${target ? `（${target}）` : ''}。`)
      void refreshPlatform().catch(() => {})
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }, [api, nodeTargetVersion, refreshPlatform, toast])

  const handleBatchUpdateMachines = useCallback(async (machineIds: string[]) => {
    try {
      const res = await api.updateMachinesBatch({
        ...(machineIds.length > 0 ? { machineIds } : {}),
        ...(nodeTargetVersion ? { version: nodeTargetVersion } : {}),
      })
      const queuedCount = res.queued.length
      const skippedCount = res.skipped.length
      const failedCount = res.failed.length
      if (queuedCount > 0 && failedCount === 0) {
        toast.success(`已向 ${queuedCount} 台节点下发更新任务${skippedCount > 0 ? `（跳过 ${skippedCount} 台）` : ''}。`)
      } else if (queuedCount > 0 && failedCount > 0) {
        toast.info(`已排队 ${queuedCount} 台，${failedCount} 台失败${skippedCount > 0 ? `，跳过 ${skippedCount} 台` : ''}。`)
      } else if (failedCount > 0) {
        toast.error(`批量更新失败：${res.failed[0]?.error || `${failedCount} 台节点未能下发更新。`}`)
      } else {
        toast.info('当前没有需要下发更新的节点。')
      }
      void refreshPlatform().catch(() => {})
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }, [api, nodeTargetVersion, refreshPlatform, toast])

  const sessionTitles = useMemo(() => new Map(allSessions.map(session => [session.id, session.title])), [allSessions])
  const previewSessionTitles = useMemo(() => new Map(previewSessions.map(item => [item.id, item.title])), [previewSessions])
  const projectNames = useMemo(() => new Map(projects.map(project => [project.id, project.name])), [projects])
  const remoteTitles = useMemo(() => new Map(remoteSessions.map(session => [session.id, session.title])), [remoteSessions])
  const title = useCallback((resource: Resource): string => {
    if (resource.kind === 'terminal' || resource.kind === 'kubernetes-logs') {
      return remoteTitles.get(resource.sessionId) ?? (resource.kind === 'terminal' ? '远程终端' : '容器日志')
    }
    if (resource.kind === 'kubernetes') {
      return resource.target?.name ?? resource.namespace ?? remoteDevices.find((item) => item.id === resource.deviceId)?.name ?? '集群资源'
    }
    if (resource.kind === 'new') return resource.resumeTitle ? `继续 ${resource.resumeTitle}` : '新对话'
    if (resource.kind === 'work-overview') return '工作总览'
    if (resource.kind === 'work-usage') return '运行统计'
    if (resource.kind === 'attachment') return '文件预览'
    if (resource.kind === 'website') return '网页预览'
    if (resource.kind === 'preview-session') return previewSessionTitles.get(resource.previewSessionId) ?? '预览会话'
    if (resource.kind === 'session') return sessionTitles.get(resource.sessionId) ?? '对话'
    if (resource.kind === 'case') return resource.title || 'Case 看板'
    if (resource.kind === 'project') return projectNames.get(resource.projectId) ?? '项目'
    if (resource.kind === 'script-run') {
      const label = scriptRunTitles[resource.runId] ?? resource.title
      return label ? `脚本日志 · ${label}` : `脚本运行 · ${resource.runId}`
    }
    if (resource.kind === 'table') return tablePaneTitles[resource.tableId] ?? resource.title ?? `数据表格 · ${resource.tableId}`
    if (resource.kind === 'memory') return memoryPaneTitles[resource.memoryId] ?? resource.title ?? `记忆 · ${resource.memoryId}`
    if (resource.kind === 'machines') return resource.machineId ? (machines.find((item) => item.id === resource.machineId)?.name ?? '机器概览') : '机器概览'
    return machines.find((item) => item.id === resource.machineId)?.name ?? '机器详情'
  }, [machines, memoryPaneTitles, previewSessionTitles, projectNames, remoteDevices, remoteTitles, scriptRunTitles, sessionTitles, tablePaneTitles])

  const popoutRemote = useCallback((resource: RemoteResource) => {
    if (!authorizedRemote(resource) || api.hasLegacyCredential) { toast.error('请使用对应账户重新打开这项资源。'); return }
    const child = window.open(buildRemoteWindowUrl(window.location.href, resource), '_blank')
    if (!child) { toast.warning('浏览器阻止了新窗口，请允许此站点打开窗口。'); return }
    child.opener = null
  }, [api, authorizedRemote, toast])

  const newRemoteTerminal = useCallback(async (session: ExternalSession) => {
    const device = remoteDevices.find((item) => item.id === session.deviceId)
    if (!device) { toast.error('连接资料不存在，请在「设备」检查。'); return }
    const limit = workspaceOpenLimit(workspaceRef.current, 'tab')
    if (limit) { toast.warning(limit); return }
    try {
      const created = await startRemote(device, session.kind === 'ssh' ? 'ssh' : 'kubernetes_exec', session.target)
      open({ kind: 'terminal', sessionId: created.id }, 'tab')
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }, [open, remoteDevices, startRemote, toast, workspaceRef])

  const reconnectRemoteTerminal = useCallback(async (paneId: string, session: ExternalSession) => {
    const device = remoteDevices.find((item) => item.id === session.deviceId)
    if (!device) { toast.error('连接资料不存在，请在「设备」检查。'); return }
    try {
      const kind = session.kind === 'ssh' ? 'ssh' : session.kind === 'kubernetes_logs' ? 'kubernetes_logs' : 'kubernetes_exec'
      const nextSession = await startRemote(device, kind, session.target)
      const nextResource: RemoteResource = { kind: kind === 'kubernetes_logs' ? 'kubernetes-logs' : 'terminal', sessionId: nextSession.id }
      setWorkspace((current) => {
        const targetPane = current.tabs.flatMap((tab) => panesOf(tab.root)).find((pane) => pane.id === paneId)
        const stillMatches = Boolean(
          targetPane &&
          (targetPane.resource.kind === 'terminal' || targetPane.resource.kind === 'kubernetes-logs') &&
          targetPane.resource.sessionId === session.id,
        )
        if (!stillMatches) return current
        return replacePaneResource(current, paneId, nextResource)
      })
      if (['closed', 'failed', 'lost'].includes(session.status)) {
        void deleteRemoteSession(session).catch(() => {})
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }, [deleteRemoteSession, remoteDevices, setWorkspace, startRemote, toast])

  const requestLayoutClose = useCallback((action: PendingLayoutClose) => {
    const current = workspaceRef.current
    const next = computeClosedWorkspace(current, action)
    if (next === current) return
    const currentPanes = current.tabs.flatMap((tab) => panesOf(tab.root))
    const survivingIds = new Set(next.tabs.flatMap((tab) => panesOf(tab.root).map((pane) => pane.id)))
    const removedPanes = currentPanes.filter((pane) => !survivingIds.has(pane.id))
    if (removedPanes.some((pane) => submittingPaneLocksRef.current.has(pane.id))) {
      toast.warning('当前新对话正在建立连接，请等待创建完成后再关闭视图。')
      return
    }
    const hasUnreachableNewDraft = removedPanes.some(
      (pane) => pane.resource.kind === 'new' && Boolean(newDraftsRef.current[pane.id]?.trim()),
    )
    if (hasUnreachableNewDraft) {
      setPendingLayoutClose(action)
      return
    }
    cleanupRemovedPanes(removedPanes.map((pane) => pane.id))
    setWorkspace(next)
  }, [cleanupRemovedPanes, newDraftsRef, setPendingLayoutClose, setWorkspace, submittingPaneLocksRef, toast, workspaceRef])

  const confirmLayoutClose = useCallback(() => {
    if (!pendingLayoutClose) return
    const action = pendingLayoutClose
    setPendingLayoutClose(null)
    const current = workspaceRef.current
    const next = computeClosedWorkspace(current, action)
    const currentPanes = current.tabs.flatMap((tab) => panesOf(tab.root))
    const survivingIds = new Set(next.tabs.flatMap((tab) => panesOf(tab.root).map((pane) => pane.id)))
    const removedIds = currentPanes.filter((pane) => !survivingIds.has(pane.id)).map((pane) => pane.id)
    cleanupRemovedPanes(removedIds)
    setWorkspace(next)
  }, [cleanupRemovedPanes, pendingLayoutClose, setPendingLayoutClose, setWorkspace, workspaceRef])

  const runAccountAction = useCallback((action: 'logout' | 'connect') => {
    setMobileRail(false)
    if (action === 'connect') setView('connect')
    else void api.logout().catch((caught) => toast.error(errorMessage(caught)))
  }, [api, setMobileRail, setView, toast])

  const requestAccountAction = useCallback((action: 'logout' | 'connect') => {
    setMobileRail(false)
    if (action === 'logout' || unsavedWorkRef.current) setPendingAccountAction(action)
    else runAccountAction(action)
  }, [runAccountAction, setMobileRail, setPendingAccountAction, unsavedWorkRef])

  const inspectMachine = useCallback((id: string) => {
    setMachineId(id)
    setView('machine')
  }, [setMachineId, setView])

  const openHarnesses = useCallback((params?: { machineId?: string; harnessId?: string; projectId?: string; cwd?: string; modelId?: string }) => {
    if (!params?.machineId) { open({ kind: 'machines' }); return }
    open({ kind: 'machine', ...params, machineId: params.machineId, section: 'harnesses' })
  }, [open])

  const perform = useCallback(async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    try {
      await action()
      try {
        await refreshPlatform()
        await refreshProjects()
      } catch (error) {
        toast.warning(`操作已提交，状态刷新失败：${errorMessage(error)}`)
      }
      return true
    } catch (error) {
      toast.error(errorMessage(error))
      return false
    } finally {
      setBusy(false)
    }
  }, [refreshPlatform, refreshProjects, setBusy, toast])

  const handleRetryPlatform = useCallback(() => {
    void perform(async () => { await refreshPlatform() })
  }, [perform, refreshPlatform])

  const handleRetryProjects = useCallback(() => {
    void refreshProjects()
  }, [refreshProjects])

  const openOrFocusSplitTable = useCallback((tableId: string, label?: string) => {
    const existing = findTableView(workspaceRef.current, tableId)
    if (!existing && open({ kind: 'table', tableId, ...(label ? { title: label } : {}) }, 'right') === false) return
    if (isPopoutMode) exitPopoutToWorkspace()
    if (label) setTablePaneTitles((prev) => (prev[tableId] === label ? prev : { ...prev, [tableId]: label }))
    if (existing) {
      setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
      selectSection('workspace')
      setMobileRail(false)
      return
    }
  }, [exitPopoutToWorkspace, isPopoutMode, open, selectSection, setMobileRail, setTablePaneTitles, setWorkspace, workspaceRef])

  const openOrFocusSplitMemory = useCallback((memoryId: string, label?: string) => {
    const existing = findMemoryView(workspaceRef.current, memoryId)
    if (!existing && open({ kind: 'memory', memoryId, ...(label ? { title: label } : {}) }, 'right') === false) return
    if (isPopoutMode) exitPopoutToWorkspace()
    if (label) setMemoryPaneTitles((prev) => (prev[memoryId] === label ? prev : { ...prev, [memoryId]: label }))
    if (existing) {
      setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
      selectSection('workspace')
      setMobileRail(false)
      return
    }
  }, [exitPopoutToWorkspace, isPopoutMode, open, selectSection, setMemoryPaneTitles, setMobileRail, setWorkspace, workspaceRef])

  const handleOpenResource = useCallback((item: ResourceActivityData) => {
    if (item.action === 'deleted') return
    if (item.resourceKind === 'session') {
      if (isPopoutMode) { exitPopoutToWorkspace(item.resourceId); return }
      open({ kind: 'session', sessionId: item.resourceId }, 'right')
      return
    }
    if (item.resourceKind === 'table') { openOrFocusSplitTable(item.resourceId, item.title); return }
    if (item.resourceKind === 'memory') { openOrFocusSplitMemory(item.resourceId, item.title); return }
    if (item.resourceKind === 'script_run') {
      const existing = findScriptRunView(workspaceRef.current, item.resourceId)
      if (!existing && open({ kind: 'script-run', runId: item.resourceId, ...(item.title ? { title: item.title } : {}) }, 'right') === false) return
      if (isPopoutMode) exitPopoutToWorkspace()
      if (item.title) setScriptRunTitles((prev) => (prev[item.resourceId] === item.title ? prev : { ...prev, [item.resourceId]: item.title }))
      if (existing) {
        setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
        selectSection('workspace')
        setMobileRail(false)
        return
      }
      return
    }
    if (item.resourceKind === 'script') {
      if (isPopoutMode) exitPopoutToWorkspace()
      setScriptsFocusTarget({ nonce: Date.now(), scriptId: item.resourceId, ...(item.projectId ? { projectId: item.projectId } : {}) })
      selectSection('scripts')
      return
    }
    if (item.resourceKind === 'drive_file') {
      if (isPopoutMode) exitPopoutToWorkspace()
      const colonIdx = item.resourceId.indexOf(':')
      const volumeId = colonIdx > 0 ? item.resourceId.slice(0, colonIdx) : undefined
      setDriveFocusTarget({ nonce: Date.now(), ...(volumeId ? { volumeId } : {}) })
      selectSection('information')
      return
    }
    if (item.resourceKind === 'file') {
      const base = origin.replace(/\/+$/, '')
      const url = `${base}/api/v1/assets/${encodeURIComponent(item.resourceId)}/content`
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = item.title || item.resourceId
      anchor.rel = 'noopener noreferrer'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      return
    }
    if (item.resourceKind === 'channel_message' || item.resourceKind === 'event') {
      if (isPopoutMode) exitPopoutToWorkspace()
      selectSection('information')
    }
  }, [exitPopoutToWorkspace, isPopoutMode, open, openOrFocusSplitMemory, openOrFocusSplitTable, selectSection, setDriveFocusTarget, setMobileRail, setScriptRunTitles, setScriptsFocusTarget, setWorkspace, workspaceRef])

  const handleOpenReference = useCallback((ref: MessageReference) => {
    if (ref.kind === 'session') {
      if (isPopoutMode) { exitPopoutToWorkspace(ref.id); return }
      open({ kind: 'session', sessionId: ref.id }, 'right')
      return
    }
    if (ref.kind === 'machine') {
      if (isPopoutMode) exitPopoutToWorkspace()
      open({ kind: 'machine', machineId: ref.id })
      return
    }
    if (ref.kind === 'memory') { openOrFocusSplitMemory(ref.id, ref.label); return }
    if (ref.kind === 'table') { openOrFocusSplitTable(ref.id, ref.label); return }
    if (ref.kind === 'device') {
      if (isPopoutMode) exitPopoutToWorkspace()
      selectSection('devices')
      return
    }
    if (ref.kind === 'drive_file') {
      if (isPopoutMode) exitPopoutToWorkspace()
      const colonIdx = ref.id.indexOf(':')
      const volumeId = colonIdx > 0 ? ref.id.slice(0, colonIdx) : undefined
      setDriveFocusTarget({ nonce: Date.now(), ...(volumeId ? { volumeId } : {}) })
      selectSection('information')
    }
  }, [exitPopoutToWorkspace, isPopoutMode, open, openOrFocusSplitMemory, openOrFocusSplitTable, selectSection, setDriveFocusTarget])

  return {
    handleUpdateMachine,
    handleBatchUpdateMachines,
    title,
    popoutRemote,
    newRemoteTerminal,
    reconnectRemoteTerminal,
    requestLayoutClose,
    confirmLayoutClose,
    runAccountAction,
    requestAccountAction,
    inspectMachine,
    openHarnesses,
    handleRetryPlatform,
    handleRetryProjects,
    openOrFocusSplitTable,
    handleOpenResource,
    handleOpenReference,
  }
}

export type UseWorkspaceRoutingParams = {
  section: PrimarySection
  setSection: Dispatch<SetStateAction<PrimarySection>>
  setVisitedSections: Dispatch<SetStateAction<ReadonlySet<PrimarySection>>>
  setDeviceResource: Dispatch<SetStateAction<DeviceResource>>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  setMobileRail: Dispatch<SetStateAction<boolean>>
  workspaceRef: MutableRefObject<WorkspaceState>
  submittingPaneLocksRef: MutableRefObject<Set<string>>
  newDraftsRef: MutableRefObject<Record<string, string>>
  newComposeRef: MutableRefObject<Record<string, NewConversationSnapshot>>
  bumpPaneRevision: (paneId: string) => void
  cleanupRemovedPanes: (paneIds: readonly string[]) => void
  remoteEnabled: boolean
  remoteDevices: readonly DeviceProfile[]
  remoteSessions: readonly ExternalSession[]
}

export function useWorkspaceRouting({
  section,
  setSection,
  setVisitedSections,
  setDeviceResource,
  setWorkspace,
  setMobileRail,
  workspaceRef,
  submittingPaneLocksRef,
  newDraftsRef,
  newComposeRef,
  bumpPaneRevision,
  cleanupRemovedPanes,
  remoteEnabled,
  remoteDevices,
  remoteSessions,
}: UseWorkspaceRoutingParams) {
  const toast = useToast()
  const selectSection = useCallback((next: PrimarySection) => {
    setSection(next)
    setVisitedSections((current) => (current.has(next) ? current : new Set([...current, next])))
    setMobileRail(false)
  }, [setMobileRail, setSection, setVisitedSections])

  const isDisposableNewPane = useCallback((pane: Pane | undefined): boolean => {
    if (!pane || pane.resource.kind !== 'new') return false
    if (hasExplicitNewContext(pane.resource)) return false
    if (submittingPaneLocksRef.current.has(pane.id)) return false
    if (newDraftsRef.current[pane.id]?.trim()) return false
    const snap = newComposeRef.current[pane.id]
    if (
      snap &&
      (snap.projectId ||
        snap.machineId ||
        snap.harnessId ||
        snap.cwd ||
        snap.modelId ||
        (snap.attachments?.length ?? 0) > 0 ||
        Object.keys(snap.nativeChoices?.values ?? {}).length > 0)
    ) {
      return false
    }
    return true
  }, [newComposeRef, newDraftsRef, submittingPaneLocksRef])

  const open = useCallback(
    (resource: Resource, request?: ShellOpenPlacement, sourcePaneId?: string): void | false => {
      let placement = typeof request === 'object' ? undefined : request
      if (typeof request === 'object' && !isWorkView(resource)) {
        // Resolving a resident session can span a tab switch. Protect both ends of the click.
        const active = activeWorkspace(workspaceRef.current)
        if (request.lockedAtClick || active.locked) {
          if (resource.kind === 'session' && focusedSessionId(active) === resource.sessionId) {
            selectSection('workspace')
            setMobileRail(false)
            return
          }
          if (resource.kind === 'preview-session') {
            const existing = findPreviewSessionView(workspaceRef.current, resource.previewSessionId)
            if (existing) {
              setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
              selectSection('workspace')
              setMobileRail(false)
              return
            }
          }
          placement = 'tab'
        }
      }
      if (resource.kind === 'website' && sourcePaneId) {
        const limit = workspaceOpenLimit(workspaceRef.current, 'right')
        if (limit) {
          toast.warning(limit)
          return false
        }
        setWorkspace(current => openWebsitePane(current, sourcePaneId, resource))
        return
      }
      if (resource.kind === 'attachment' && sourcePaneId) {
        const limit = attachmentPaneLimit(workspaceRef.current, resource.sessionId, resource.viewId)
        if (limit) {
          toast.warning(limit)
          return false
        }
        setWorkspace(current => openAttachmentPane(current, sourcePaneId, resource.sessionId, resource.assetId, resource.viewId))
        return
      }
      if (resource.kind === 'machine' || resource.kind === 'machines') {
        setDeviceResource(resource.kind === 'machine' ? { ...resource, section: resolveMachineSection(resource.section) } : resource)
        selectSection('devices')
        return
      }
      if (isWorkView(resource) && !placement) {
        const limit = workspaceOpenLimit(workspaceRef.current, 'tab')
        if (limit && !findWorkView(workspaceRef.current, resource.kind)) {
          toast.warning(limit)
          return false
        }
        setWorkspace(current => openOrFocusWorkView(current, resource.kind))
        selectSection('workspace')
        setMobileRail(false)
        return
      }
      const currentWorkspace = workspaceRef.current
      if (!placement && remoteResourceKey(resource)) {
        const existing = findRemoteView(currentWorkspace, resource as RemoteResource)
        if (existing) {
          setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
          selectSection('workspace')
          setMobileRail(false)
          return
        }
      }
      if (!placement) {
        const existing =
          resource.kind === 'session' ? findSessionView(currentWorkspace, resource.sessionId)
            : resource.kind === 'preview-session' ? findPreviewSessionView(currentWorkspace, resource.previewSessionId)
            : resource.kind === 'case' ? findCaseView(currentWorkspace, resource.caseId)
            : resource.kind === 'project' ? findProjectView(currentWorkspace, resource.projectId)
              : resource.kind === 'script-run' ? findScriptRunView(currentWorkspace, resource.runId)
                : resource.kind === 'table' ? findTableView(currentWorkspace, resource.tableId)
                  : resource.kind === 'memory' ? findMemoryView(currentWorkspace, resource.memoryId)
                    : resource.kind === 'new' ? findProjectHomeView(currentWorkspace, resource, newComposeRef.current)
                      : null
        if (existing) {
          setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
          selectSection('workspace')
          setMobileRail(false)
          return
        }
      }
      let targetPlacement: OpenPlacement = section === 'workspace' ? (placement ?? 'tab') : 'tab'
      if (targetPlacement === 'focused') {
        const currentActive = activeWorkspace(currentWorkspace)
        const currentPanes = panesOf(currentActive.root)
        const focusedPane = currentPanes.find((pane) => pane.id === currentActive.focusedPaneId) ?? currentPanes[0]
        if (focusedPane?.resource.kind === 'new' && !isDisposableNewPane(focusedPane)) {
          targetPlacement = 'tab'
        } else if (focusedPane) {
          bumpPaneRevision(focusedPane.id)
          cleanupRemovedPanes([focusedPane.id])
        }
      }
      const limit = workspaceOpenLimit(currentWorkspace, targetPlacement)
      if (limit) {
        toast.warning(limit)
        return false
      }
      setWorkspace((current) => openResource(current, resource, targetPlacement))
      selectSection('workspace')
      setMobileRail(false)
    },
    [bumpPaneRevision, cleanupRemovedPanes, isDisposableNewPane, newComposeRef, section, selectSection, setDeviceResource, setMobileRail, setWorkspace, toast, workspaceRef],
  )

  const authorizedRemote = useCallback(
    (resource: RemoteResource) => {
      if (!remoteEnabled) return false
      if (resource.kind === 'kubernetes') return remoteDevices.some((device) => device.id === resource.deviceId && device.type === 'kubernetes')
      return remoteSessions.some((session) => session.id === resource.sessionId && (resource.kind === 'kubernetes-logs' ? session.kind === 'kubernetes_logs' : session.kind !== 'kubernetes_logs'))
    },
    [remoteDevices, remoteEnabled, remoteSessions],
  )

  return { selectSection, isDisposableNewPane, open, authorizedRemote }
}
