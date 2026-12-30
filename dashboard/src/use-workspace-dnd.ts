import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, DragEvent as ReactDragEvent, RefObject, SetStateAction } from 'react'
import type { PlatformApi } from './api'
import { canCreateProjectSession } from './composer-helpers'
import type { ComposerReferenceOption } from './composer-helpers'
import type { DeviceProfile } from './device-resource-contract'
import type { NewConversationSnapshot } from './new-conversation'
import type { RemoteSession as ExternalSession } from './remote-contract'
import type { ToastApi } from './toast'
import type { Project, Session, User } from './types'
import type { PreviewSession } from './preview-session-contract'
import type { ActiveCanvasDrag } from './workspace-canvas'
import {
  activateTab,
  activeWorkspace,
  canAddWorkspacePanes,
  canAddWorkspaceTab,
  createPreviewSessionResource,
  detachPaneToTab,
  dockResourceAtPane,
  focusPane,
  mergeTabIntoPane,
  movePaneToPane,
  openResourceAtTabIndex,
  panesOf,
  remoteResourceKey,
  reorderTabs,
  splitPane,
  WORKSPACE_PANE_LIMIT_MESSAGE,
  WORKSPACE_TAB_LIMIT_MESSAGE,
} from './workspace-state'
import type { DockPosition, Pane, RemoteResource, Resource, WorkspaceState } from './workspace-state'
import {
  WORKSPACE_DRAG_MIME,
  createRandomToken,
  hasNonTextDropPayload,
  parseAndValidateWorkspaceDrag,
  serializeWorkspaceDrag,
} from './workspace-window-sync'
import type { WorkspaceDragSource } from './workspace-window-sync'

export function useWorkspaceDnd(options: {
  api: PlatformApi
  activeUser: User | null
  dragAccountScope: string
  workspace: WorkspaceState
  workspaceRef: RefObject<WorkspaceState>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  allSessions: readonly Session[]
  previewSessions?: readonly PreviewSession[]
  projects: readonly Project[]
  remoteSessions: readonly ExternalSession[]
  remoteDevices: readonly DeviceProfile[]
  authorizedRemote: (resource: RemoteResource) => boolean
  isDisposableNewPane: (pane: Pane | undefined) => boolean
  bumpPaneRevision: (paneId: string) => void
  cleanupRemovedPanes: (paneIds: readonly string[]) => void
  newDraftsRef: RefObject<Record<string, string>>
  setNewDrafts: Dispatch<SetStateAction<Record<string, string>>>
  newComposeRef: RefObject<Record<string, NewConversationSnapshot>>
  setNewComposeByPane: Dispatch<SetStateAction<Record<string, NewConversationSnapshot>>>
  onInjectReference: (targetKey: string, option: ComposerReferenceOption) => void
  toast: ToastApi
}) {
  const {
    api,
    activeUser,
    dragAccountScope,
    workspace,
    workspaceRef,
    setWorkspace,
    allSessions,
    previewSessions = [],
    projects,
    remoteSessions,
    remoteDevices,
    authorizedRemote,
    isDisposableNewPane,
    bumpPaneRevision,
    cleanupRemovedPanes,
    newDraftsRef,
    setNewDrafts,
    newComposeRef,
    setNewComposeByPane,
    onInjectReference,
    toast,
  } = options

  const [activeDrag, setActiveDrag] = useState<WorkspaceDragSource | null>(null)
  const [movingPane, setMovingPane] = useState<{ paneId: string; identity: string } | null>(null)
  const [tabDropIndex, setTabDropIndex] = useState<number | null>(null)

  const dragInstanceIdRef = useRef<string>(createRandomToken())
  const splitAttachmentSeqRef = useRef(0)
  const moveGeneration = useRef(0)
  const moveChoice = useRef<symbol | null>(null)

  const cancelMoveMode = useCallback(() => {
    moveGeneration.current++
    moveChoice.current = null
    setMovingPane(null)
  }, [])

  const clearMovingPaneIfRemoved = useCallback((removed: ReadonlySet<string>) => {
    moveGeneration.current++
    moveChoice.current = null
    setMovingPane((current) => (current && removed.has(current.paneId) ? null : current))
  }, [])

  useEffect(() => {
    if (!activeDrag) return
    const clear = () => {
      setActiveDrag(null)
      setTabDropIndex(null)
    }
    window.addEventListener('dragend', clear)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('blur', clear)
    }
  }, [activeDrag])

  useEffect(() => {
    if (!movingPane) return
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault()
        cancelMoveMode()
      }
    }
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [movingPane, cancelMoveMode])

  const startWorkspaceDrag = useCallback((event: ReactDragEvent<HTMLElement>, source: WorkspaceDragSource) => {
    cancelMoveMode()
    const payload = serializeWorkspaceDrag({
      version: 1,
      instanceId: dragInstanceIdRef.current,
      accountScope: dragAccountScope,
      source,
    })
    event.dataTransfer.setData(WORKSPACE_DRAG_MIME, payload)
    event.dataTransfer.effectAllowed =
      source.kind === 'rail-session' || source.kind === 'rail-preview' || source.kind === 'rail-resource'
        ? 'copy'
        : source.kind === 'pane'
          ? 'copyMove'
          : 'move'
    setActiveDrag(source)
  }, [cancelMoveMode, dragAccountScope])

  const resolveRailPaneDrop = useCallback((event: ReactDragEvent<HTMLElement>): Resource | null => {
    const raw = event.dataTransfer.getData(WORKSPACE_DRAG_MIME)
    if (!raw) return null
    const parsed = parseAndValidateWorkspaceDrag(raw, dragInstanceIdRef.current, dragAccountScope)
    if (!parsed.ok) return null
    const dragSource = parsed.source
    if (dragSource.kind !== 'pane') return null
    const tab = workspaceRef.current.tabs.find((item) => item.id === dragSource.tabId)
    const pane = tab ? panesOf(tab.root).find((item) => item.id === dragSource.paneId) : undefined
    return pane ? pane.resource : null
  }, [dragAccountScope, workspaceRef])

  const endWorkspaceDrag = useCallback(() => {
    setActiveDrag(null)
    setTabDropIndex(null)
  }, [])

  const resolveValidatedDrop = useCallback((event: ReactDragEvent<HTMLElement>): WorkspaceDragSource | null => {
    const raw = event.dataTransfer.getData(WORKSPACE_DRAG_MIME)
    if (!raw) {
      if (hasNonTextDropPayload(event.dataTransfer)) {
        toast.error('无法放置外部内容：仅支持拖入当前账户内的会话或工作区面板。')
      }
      return null
    }
    const result = parseAndValidateWorkspaceDrag(raw, dragInstanceIdRef.current, dragAccountScope)
    if (!result.ok) {
      toast.error(result.reason)
      return null
    }
    return result.source
  }, [dragAccountScope, toast])

  const resolveRailDropReference = useCallback((
    source: Extract<WorkspaceDragSource, { kind: 'rail-session' | 'rail-resource' }>,
    excludeSessionId?: string,
  ): ComposerReferenceOption | null => {
    if (source.kind === 'rail-session') {
      if (excludeSessionId && source.sessionId === excludeSessionId) {
        toast.info('当前对话无需引用自身。')
        return null
      }
      const target = allSessions.find((item) => item.id === source.sessionId)
      if (!target) {
        toast.error('无法引用该会话：会话不存在或当前账户无权访问。')
        return null
      }
      return { kind: 'session', id: target.id, label: target.title, sublabel: target.harnessId, harnessId: target.harnessId }
    }
    const remoteRes = source.resource
    if (!authorizedRemote(remoteRes)) {
      toast.error('远程资源不存在或当前账户无权访问。')
      return null
    }
    const deviceId = remoteRes.kind === 'kubernetes'
      ? remoteRes.deviceId
      : remoteSessions.find((s) => s.id === remoteRes.sessionId)?.deviceId
    const device = deviceId ? remoteDevices.find((d) => d.id === deviceId) : undefined
    if (!device) {
      toast.error('无法引用该连接设备。')
      return null
    }
    return { kind: 'device', id: device.id, label: device.name, sublabel: device.type, deviceType: device.type }
  }, [allSessions, authorizedRemote, remoteDevices, remoteSessions, toast])

  const handlePaneDrop = useCallback(async (event: ReactDragEvent<HTMLElement>, targetPaneId: string, position: DockPosition) => {
    const source = resolveValidatedDrop(event)
    endWorkspaceDrag()
    if (!source) return
    if (!await api.confirmAccountActor()) return
    const current = workspaceRef.current
    const activeTab = activeWorkspace(current)
    const targetPane = panesOf(activeTab.root).find((pane) => pane.id === targetPaneId)
    if (!targetPane) {
      toast.error('目标面板已不存在，请重新选择放置位置。')
      return
    }
    if (
      position === 'center' &&
      (source.kind === 'rail-session' || source.kind === 'rail-resource') &&
      (targetPane.resource.kind === 'new' || targetPane.resource.kind === 'session')
    ) {
      if (targetPane.resource.kind === 'session') {
        const targetSessionId = targetPane.resource.sessionId
        const hostSession = allSessions.find((item) => item.id === targetSessionId)
        const hostProject = hostSession?.projectId ? projects.find((item) => item.id === hostSession.projectId) : undefined
        const hostReadOnly = hostSession
          ? (hostSession.sharedAccess
              ? !(hostSession.sharedAccess.contentMode === 'live' && hostSession.sharedAccess.permission === 'write')
              : hostSession.ownerId && activeUser?.id && hostSession.ownerId !== activeUser.id
                ? true
                : hostSession.projectId
                  ? (!hostProject || !canCreateProjectSession(hostProject.myRole))
                  : false)
          : true
        if (!hostSession || hostReadOnly || Boolean(hostSession.archivedAt) || hostSession.status === 'closed' || hostSession.status === 'closing') {
          toast.info('当前对话不可输入，无法添加 @ 引用；请拖至面板边缘进行分屏。')
          return
        }
        const option = resolveRailDropReference(source, targetSessionId)
        if (!option) return
        setWorkspace((state) => focusPane(state, targetPane.id))
        onInjectReference(`pane:${targetPane.id}`, option)
        return
      }
      const option = resolveRailDropReference(source)
      if (!option) return
      setWorkspace((state) => focusPane(state, targetPane.id))
      onInjectReference(`pane:${targetPane.id}`, option)
      return
    }
    if (source.kind === 'rail-preview') {
      if (!previewSessions.some((item) => item.id === source.previewSessionId)) {
        toast.error('无法打开该 Preview Session：已移除或当前账户无权访问。')
        return
      }
      const resource = createPreviewSessionResource(source.previewSessionId)
      const samePreview = targetPane.resource.kind === 'preview-session' && targetPane.resource.previewSessionId === source.previewSessionId
      const centerMode = isDisposableNewPane(targetPane) ? 'replace' : 'new-tab'
      if (position === 'center' && centerMode === 'new-tab' && !samePreview && !canAddWorkspaceTab(current)) {
        toast.warning(WORKSPACE_TAB_LIMIT_MESSAGE)
        return
      }
      if (position !== 'center' && !canAddWorkspacePanes(activeTab)) {
        toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
        return
      }
      if (position === 'center' && centerMode === 'replace') {
        bumpPaneRevision(targetPane.id)
        cleanupRemovedPanes([targetPane.id])
      }
      setWorkspace((state) => dockResourceAtPane(state, resource, targetPaneId, position, centerMode))
      return
    }
    if (source.kind === 'rail-resource' || source.kind === 'rail-session') {
      if (source.kind === 'rail-resource' && !authorizedRemote(source.resource)) {
        toast.error('远程资源不存在或当前账户无权访问。')
        return
      }
      if (source.kind === 'rail-session' && !allSessions.some((item) => item.id === source.sessionId)) {
        toast.error('无法打开该会话：会话不存在或当前账户无权访问。')
        return
      }
      const resource = source.kind === 'rail-resource' ? source.resource : { kind: 'session' as const, sessionId: source.sessionId }
      const centerMode = isDisposableNewPane(targetPane) ? 'replace' : 'new-tab'
      const sameRemote = source.kind === 'rail-resource' && remoteResourceKey(source.resource) === remoteResourceKey(targetPane.resource)
      if (position === 'center' && centerMode === 'new-tab' && !sameRemote && !canAddWorkspaceTab(current)) {
        toast.warning(WORKSPACE_TAB_LIMIT_MESSAGE)
        return
      }
      if (position !== 'center' && !canAddWorkspacePanes(activeTab)) {
        toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
        return
      }
      if (position === 'center' && centerMode === 'replace') {
        bumpPaneRevision(targetPane.id)
        cleanupRemovedPanes([targetPane.id])
      }
      setWorkspace((state) => dockResourceAtPane(state, resource, targetPaneId, position, centerMode))
      return
    }
    if (source.kind === 'pane') {
      const sourceTab = current.tabs.find((tab) => panesOf(tab.root).some((pane) => pane.id === source.paneId))
      if (!sourceTab) {
        toast.error('拖动的面板已关闭或不可用。')
        return
      }
      if (position !== 'center' && sourceTab !== activeTab && !canAddWorkspacePanes(activeTab)) {
        toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
        return
      }
      setWorkspace((state) => movePaneToPane(state, source.paneId, targetPaneId, position))
      return
    }
    const sourceTab = current.tabs.find((tab) => tab.id === source.tabId)
    if (!sourceTab || !sourceTab.root) {
      toast.error('拖动的工作区标签已不存在。')
      return
    }
    if (sourceTab.id === activeTab.id) return
    const sourceCount = panesOf(sourceTab.root).length
    if (sourceCount > 1 && position === 'center') {
      toast.warning('包含多个分屏的标签不支持覆盖中心区域，请拖到标签栏排序或面板边缘分屏。')
      return
    }
    if (position !== 'center' && !canAddWorkspacePanes(activeTab, sourceCount)) {
      toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
      return
    }
    setWorkspace((state) => mergeTabIntoPane(state, source.tabId, targetPaneId, position))
  }, [
    activeUser?.id,
    allSessions,
    api,
    authorizedRemote,
    bumpPaneRevision,
    cleanupRemovedPanes,
    endWorkspaceDrag,
    isDisposableNewPane,
    onInjectReference,
    projects,
    resolveRailDropReference,
    resolveValidatedDrop,
    setWorkspace,
    toast,
    previewSessions,
    workspaceRef,
  ])

  const handleTabBarDrop = useCallback(async (event: ReactDragEvent<HTMLElement>, targetIndex?: number) => {
    const source = resolveValidatedDrop(event)
    endWorkspaceDrag()
    if (!source) return
    if (!await api.confirmAccountActor()) return
    const current = workspaceRef.current
    if ((source.kind === 'rail-session' || source.kind === 'rail-preview' || source.kind === 'rail-resource') && !canAddWorkspaceTab(current)) {
      toast.warning(WORKSPACE_TAB_LIMIT_MESSAGE)
      return
    }
    if (source.kind === 'rail-preview') {
      if (!previewSessions.some((item) => item.id === source.previewSessionId)) {
        toast.error('无法打开该 Preview Session：已移除或当前账户无权访问。')
        return
      }
      setWorkspace((state) => openResourceAtTabIndex(state, createPreviewSessionResource(source.previewSessionId), targetIndex))
      return
    }
    if (source.kind === 'rail-resource') {
      if (!authorizedRemote(source.resource)) {
        toast.error('远程资源不存在或当前账户无权访问。')
        return
      }
      setWorkspace((state) => openResourceAtTabIndex(state, source.resource, targetIndex))
      return
    }
    if (source.kind === 'rail-session') {
      const targetSession = allSessions.find((item) => item.id === source.sessionId)
      if (!targetSession) {
        toast.error('无法打开该会话：会话不存在或当前账户无权访问。')
        return
      }
      setWorkspace((state) => openResourceAtTabIndex(state, { kind: 'session', sessionId: targetSession.id }, targetIndex))
      return
    }
    if (source.kind === 'tab') {
      if (!current.tabs.some((tab) => tab.id === source.tabId)) {
        toast.error('拖动的工作区标签已不存在。')
        return
      }
      setWorkspace((state) => {
        const reordered = targetIndex === undefined ? state : reorderTabs(state, source.tabId, targetIndex)
        return activateTab(reordered, source.tabId)
      })
      return
    }
    const sourceTab = current.tabs.find((tab) => panesOf(tab.root).some((pane) => pane.id === source.paneId))
    if (!sourceTab) {
      toast.error('拖动的面板已关闭或不可用。')
      return
    }
    if (sourceTab.root?.type === 'split' && !canAddWorkspaceTab(current)) {
      toast.warning(WORKSPACE_TAB_LIMIT_MESSAGE)
      return
    }
    setWorkspace((state) => detachPaneToTab(state, source.paneId, targetIndex))
  }, [allSessions, api, authorizedRemote, endWorkspaceDrag, previewSessions, resolveValidatedDrop, setWorkspace, toast, workspaceRef])

  const handleSplitWithDuplicatePreserve = useCallback((paneId: string, direction: 'horizontal' | 'vertical') => {
    const current = workspaceRef.current
    const active = activeWorkspace(current)
    const sourcePane = panesOf(active.root).find((pane) => pane.id === paneId)
    if (sourcePane && !canAddWorkspacePanes(active)) {
      toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
      return
    }
    const next = splitPane(current, paneId, direction)
    if (next === current) return
    const newFocusedId = activeWorkspace(next).focusedPaneId
    if (sourcePane?.resource.kind === 'new' && newFocusedId && newFocusedId !== paneId) {
      const sourceDraft = newDraftsRef.current[paneId]
      const sourceSnap = newComposeRef.current[paneId]
      if (sourceDraft) setNewDrafts((drafts) => ({ ...drafts, [newFocusedId]: sourceDraft }))
      if (sourceSnap) {
        const clonedAttachments = sourceSnap.attachments?.length
          ? sourceSnap.attachments.map((att) => {
              const independentPreview =
                att.file &&
                att.mediaType.startsWith('image/') &&
                typeof URL !== 'undefined' &&
                typeof URL.createObjectURL === 'function'
                  ? URL.createObjectURL(att.file)
                  : att.previewUrl
              return {
                ...att,
                localId: `att-split-${Date.now()}-${++splitAttachmentSeqRef.current}`,
                previewUrl: independentPreview,
              }
            })
          : undefined
        const clonedSnap: NewConversationSnapshot = {
          ...sourceSnap,
          ...(clonedAttachments ? { attachments: clonedAttachments } : {}),
        }
        newComposeRef.current = { ...newComposeRef.current, [newFocusedId]: clonedSnap }
        setNewComposeByPane((snaps) => ({ ...snaps, [newFocusedId]: clonedSnap }))
      }
    }
    setWorkspace(next)
  }, [newComposeRef, newDraftsRef, setNewComposeByPane, setNewDrafts, setWorkspace, toast, workspaceRef])

  const startMovePane = useCallback((paneId: string) => {
    moveGeneration.current++
    moveChoice.current = null
    setActiveDrag(null)
    setMovingPane({ paneId, identity: api.identityKey })
  }, [api])

  const chooseDockPosition = useCallback(async (targetPaneId: string, position: DockPosition) => {
    if (!movingPane || movingPane.identity !== api.identityKey) {
      toast.error('账户已变化，请重新选择需要移动的面板。')
      cancelMoveMode()
      return
    }
    const generation = moveGeneration.current
    const choice = Symbol()
    moveChoice.current = choice
    if (!await api.confirmAccountActor()) return
    if (moveGeneration.current !== generation || moveChoice.current !== choice || movingPane.identity !== api.identityKey) return
    const current = workspaceRef.current
    const source = current.tabs.find(tab => panesOf(tab.root).some(pane => pane.id === movingPane.paneId))
    const target = current.tabs.find(tab => panesOf(tab.root).some(pane => pane.id === targetPaneId))
    if (!source || !target || movingPane.paneId === targetPaneId) {
      toast.warning('请选择另一个可用面板作为目标。')
      return
    }
    if (position !== 'center' && source !== target && !canAddWorkspacePanes(target)) {
      toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
      return
    }
    setWorkspace(movePaneToPane(current, movingPane.paneId, targetPaneId, position))
    cancelMoveMode()
  }, [api, cancelMoveMode, movingPane, setWorkspace, toast, workspaceRef])

  const activeCanvasDrag: ActiveCanvasDrag | null = useMemo(() => {
    const moveSourceTab = movingPane
      ? workspace.tabs.find((tab) => panesOf(tab.root).some((pane) => pane.id === movingPane.paneId))
      : undefined
    const canvasSource: WorkspaceDragSource | null = activeDrag ?? (movingPane && moveSourceTab ? { kind: 'pane', tabId: moveSourceTab.id, paneId: movingPane.paneId } : null)
    if (!canvasSource) return null
    if (canvasSource.kind === 'rail-session') return { kind: 'rail-session', sessionId: canvasSource.sessionId }
    if (canvasSource.kind === 'rail-preview') return { kind: 'rail-preview', previewSessionId: canvasSource.previewSessionId }
    if (canvasSource.kind === 'rail-resource') return { kind: 'rail-resource' }
    if (canvasSource.kind === 'pane') return { kind: 'pane', sourceTabId: canvasSource.tabId, sourcePaneId: canvasSource.paneId }
    return {
      kind: 'tab',
      sourceTabId: canvasSource.tabId,
      multiPaneTab: panesOf(workspace.tabs.find((tab) => tab.id === canvasSource.tabId)?.root ?? null).length > 1,
    }
  }, [activeDrag, movingPane, workspace.tabs])

  const reset = useCallback(() => {
    dragInstanceIdRef.current = createRandomToken()
    setActiveDrag(null)
    cancelMoveMode()
    setTabDropIndex(null)
  }, [cancelMoveMode])

  return {
    activeDrag,
    movingPane,
    tabDropIndex,
    setTabDropIndex,
    activeCanvasDrag,
    cancelMoveMode,
    clearMovingPaneIfRemoved,
    startWorkspaceDrag,
    endWorkspaceDrag,
    resolveValidatedDrop,
    resolveRailPaneDrop,
    resolveRailDropReference,
    handlePaneDrop,
    handleTabBarDrop,
    handleSplitWithDuplicatePreserve,
    startMovePane,
    chooseDockPosition,
    reset,
  }
}
