import { Component, createRef, memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Archive, ArchiveRestore, ArrowRightLeft, Bot, ChevronDown, ChevronRight, Clock, Columns2, ExternalLink, FolderKanban, Layers, LayoutDashboard, MessageSquare, Monitor, Network, PanelBottomOpen, PanelLeftClose, PanelLeftOpen, PanelRightOpen, PanelTopOpen, Pause, Pencil, Play, Plus, RefreshCw, Search, Shield, SlidersHorizontal, SquarePen, Trash2 } from 'lucide-react'
import type { PlatformApi } from './api'
import type { Machine, Project, ResidentAgent, ResidentAgentScope, Session, User } from './types'
import { residentAgentRoleKindLabels } from './types'
import { createPreviewSessionResource, websiteAddress } from './workspace-state'
import type { OpenPlacement, Resource, WorkspaceSidebar } from './workspace-state'
import { ActionMenu, Button, ConfirmDialog, ContextMenu, Modal, statusNames } from './ui'
import {
  defaultPreviewUrlTitle,
  type CreatePreviewSessionInput,
  type PreviewSession,
  type UpdatePreviewSessionInput,
} from './preview-session-contract'
import { PreviewSessionIcon } from './preview-plugin-icon'
import {
  EditPreviewSessionModal,
  extractDroppedHttpUrl,
  PreviewSessionLauncherModal,
  uploadFilesAsPreviewSessions,
  type PreviewLauncherTarget,
} from './preview-session-launcher'
import { useToast } from './toast'
import { errorMessage } from './use-platform'
import { ProjectTimers } from './project-timers'
import { ResidentManagementDialog } from './resident-management-dialog'
import { canBindResident, canChangeResidentManagement } from './resident-management'
import type { ActionMenuItem } from './ui'
import { canCreateProjectSession, canManageProject } from './composer-helpers'
import { isBusySession, sessionArchiveAction } from './session-state'
import { HarnessIcon } from './harness-icon'
import { SessionQuestionMark } from './session-question-provider'
import { harnessLabel } from './harness-label'
import { SessionActivity } from './session-activity'
import { RemoteResourceTree } from './remote-resource-tree'
import { remoteSessionLabel } from './remote-session-label'
import { remoteQueryKey } from './use-remote-workspace'
import type { RemoteWorkspace } from './use-remote-workspace'
import type { RemoteDrag } from './kubernetes-workspace'
import { buildAccountViewScope, hasWorkspaceDragType } from './workspace-window-sync'
import { useWorkspaceFilters } from './use-workspace-filters'
import { MachineIcon } from './machine-icon'
import { NavTree, NavTreeItem } from './nav-tree'
import { currentResidentSession } from './resident-agent-helpers'
import { buildResidentAgentTree, ResidentRoleIcon } from './resident-agent-modal'
import type { ResidentAgentTreeNode } from './resident-agent-modal'
import { RAIL_DEFAULT_WIDTH, RAIL_MAX_WIDTH, RAIL_MIN_WIDTH, RailSearch, useRailResize } from './section-rail'

type Props = {
  sidebar?: WorkspaceSidebar
  onSidebarChange?: (update: (prev: WorkspaceSidebar) => WorkspaceSidebar) => void
  remote?: RemoteWorkspace
  onRemoteDragStart?: RemoteDrag
  api: PlatformApi | null
  user?: User
  isLegacy?: boolean
  machines: Machine[]
  sessions: Session[]
  previewSessions?: readonly PreviewSession[]
  previewSessionsLoaded?: boolean
  residentAgents?: readonly ResidentAgent[]
  unreadSessionIds?: ReadonlySet<string>
  projects: Project[]
  selected: Resource | undefined
  collapsed?: boolean
  error?: boolean
  onCollapse?: () => void
  onOpen: (resource: Resource, placement?: OpenPlacement) => void
  onCreatePreviewSession?: (input: CreatePreviewSessionInput) => Promise<PreviewSession>
  onSyncPreviewSession?: (id: string) => Promise<PreviewSession>
  onUpdatePreviewSession?: (id: string, input: UpdatePreviewSessionInput) => Promise<PreviewSession>
  onDeletePreviewSession?: (id: string) => Promise<void>
  onPreviewSessionDragStart?: (event: DragEvent<HTMLElement>, item: PreviewSession) => void
  onPreviewSessionDragEnd?: () => void
  resolveDroppedPaneResource?: (event: DragEvent<HTMLElement>) => Resource | null
  onOpenResidentAgent?: (agent: ResidentAgent, placement?: OpenPlacement) => void
  onCreateResidentAgent?: (params: { scope: ResidentAgentScope; projectId?: string; parentAgentId?: string; bindSession?: Session }) => void
  onSetResidentManagement?: (sessionId: string, enabled: boolean) => Promise<void>
  onEditResidentAgent?: (agent: ResidentAgent) => void
  onRolloverResidentAgent?: (agent: ResidentAgent) => void
  onToggleResidentAgentEnabled?: (agent: ResidentAgent, enabled: boolean) => void
  onDeleteResidentAgent?: (agent: ResidentAgent) => void
  onPopoutSession?: (sessionId: string) => void
  canControlSession?: (session: Session) => boolean
  onArchiveSession?: (session: Session) => void
  onUnarchiveSession?: (session: Session) => void
  onDeleteSession?: (session: Session) => void
  onPurgeArchivedSessions?: (sessions: Session[]) => void
  onHandoffSession?: (session: Session) => void
  onSessionDragStart?: (event: DragEvent<HTMLElement>, session: Session) => void
  onSessionDragEnd?: () => void
  onNewProject: () => void
  onAcceptInvite: () => void
  onConnect: () => void
  onLogout: () => void
}

type SessionTreeNode = {
  session: Session
  children: SessionTreeNode[]
}

export function groupSessionTree(
  groupSessions: readonly Session[],
  allById?: ReadonlyMap<string, Session>,
): SessionTreeNode[] {
  const nodeMap = new Map<string, SessionTreeNode>(
    groupSessions.map((session) => [session.id, { session, children: [] }]),
  )

  function findParent(session: Session): SessionTreeNode | undefined {
    const visited = new Set([session.id])
    let parent: SessionTreeNode | undefined
    // Drop the parent link for cycle members, while keeping their descendants attached.
    for (let id = session.parentSessionId; id;) {
      if (visited.has(id)) return id === session.id ? undefined : parent
      visited.add(id)
      const ancestor = nodeMap.get(id)
      parent ??= ancestor
      id = (ancestor?.session ?? allById?.get(id))?.parentSessionId
    }
    return parent
  }

  const roots: SessionTreeNode[] = []
  for (const node of nodeMap.values()) {
    const parent = findParent(node.session)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

type RailContextMenu = {
  x: number
  y: number
  label: string
  items: ActionMenuItem[]
  host: HTMLElement | null
}

const EMPTY_RESIDENT_AGENTS: ResidentAgent[] = []
const EMPTY_PREVIEW_SESSIONS: PreviewSession[] = []

type RailScrollProps = Pick<Props, 'sessions' | 'unreadSessionIds'> & { viewKey: string; children: ReactNode }
type RailAnchor = { row: HTMLElement; top: number }

// Capture the rows the user is reading before React inserts or removes siblings.
// An effect after the update would only see their new positions.
class RailScrollArea extends Component<RailScrollProps, object, RailAnchor[]> {
  private viewport = createRef<HTMLDivElement>()

  getSnapshotBeforeUpdate(previous: RailScrollProps) {
    const viewport = this.viewport.current
    if (!viewport || viewport.scrollTop <= 0 || previous.viewKey !== this.props.viewKey ||
        (previous.sessions === this.props.sessions && previous.unreadSessionIds === this.props.unreadSessionIds)) return null

    const bounds = viewport.getBoundingClientRect()
    const rows = viewport.querySelectorAll<HTMLElement>('[data-nav-tree-row]')
    // Rows are in vertical order. Avoid measuring every offscreen row in large projects.
    let first = 0
    let end = rows.length
    while (first < end) {
      const mid = (first + end) >>> 1
      if (rows[mid].getBoundingClientRect().bottom <= bounds.top) first = mid + 1
      else end = mid
    }
    const anchors: RailAnchor[] = []
    for (let i = first; i < rows.length; i++) {
      const top = rows[i].getBoundingClientRect().top
      if (top >= bounds.bottom) break
      anchors.push({ row: rows[i], top: top - bounds.top })
    }
    return anchors
  }

  componentDidUpdate(_previous: RailScrollProps, _state: object, anchors?: RailAnchor[] | null) {
    const viewport = this.viewport.current
    if (!viewport) return
    const anchor = anchors?.find(({ row }) => viewport.contains(row))
    if (!anchor) return
    const delta = anchor.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) >= 0.5) viewport.scrollTop += delta
  }

  render() {
    return <div ref={this.viewport} className="rail-resources">{this.props.children}</div>
  }
}

export const WorkspaceRail = memo(function WorkspaceRail({
  sidebar: preferences,
  onSidebarChange,
  remote,
  onRemoteDragStart,
  api,
  user,
  isLegacy = false,
  machines,
  sessions,
  previewSessions = EMPTY_PREVIEW_SESSIONS,
  residentAgents = EMPTY_RESIDENT_AGENTS,
  unreadSessionIds,
  projects,
  selected,
  collapsed = false,
  error = false,
  onCollapse,
  onOpen,
  onCreatePreviewSession,
  onSyncPreviewSession,
  onUpdatePreviewSession,
  onDeletePreviewSession,
  onPreviewSessionDragStart,
  onPreviewSessionDragEnd,
  resolveDroppedPaneResource,
  onOpenResidentAgent,
  onCreateResidentAgent,
  onSetResidentManagement,
  onEditResidentAgent,
  onRolloverResidentAgent,
  onToggleResidentAgentEnabled,
  onDeleteResidentAgent,
  onPopoutSession,
  canControlSession,
  onArchiveSession,
  onUnarchiveSession,
  onDeleteSession,
  onPurgeArchivedSessions,
  onHandoffSession,
  onSessionDragStart,
  onSessionDragEnd,
  onNewProject,
}: Props) {
  const [search, setSearch] = useState('')
  const scope = buildAccountViewScope(api?.origin ?? '', user?.id, isLegacy)
  const [localSidebar, setLocalSidebar] = useState<WorkspaceSidebar>({})
  const sidebar = preferences ?? localSidebar
  const setSidebar = onSidebarChange ?? setLocalSidebar
  const { filters, toggle } = useWorkspaceFilters(scope, onSidebarChange ? {
    filters: sidebar.filters,
    onChange: next => setSidebar(prev => ({ ...prev, filters: next })),
  } : undefined)
  const { projects: showProjects, machines: showMachines, archived: showArchived } = filters
  const folded = useMemo(() => new Set(sidebar.foldedMachines), [sidebar.foldedMachines])
  const foldedProjects = useMemo(() => new Set(sidebar.foldedProjects), [sidebar.foldedProjects])
  const foldedDevices = useMemo(() => new Set(sidebar.foldedDevices), [sidebar.foldedDevices])
  const expandedClusters = useMemo(() => new Set(sidebar.expandedClusters), [sidebar.expandedClusters])
  const toast = useToast()
  const [managementTarget, setManagementTarget] = useState<Session | null>(null)
  const [personalTimersOpen, setPersonalTimersOpen] = useState(false)
  const [launcherTarget, setLauncherTarget] = useState<PreviewLauncherTarget | null>(null)
  const [editingPreviewSession, setEditingPreviewSession] = useState<PreviewSession | null>(null)
  const [deletePreviewTarget, setDeletePreviewTarget] = useState<PreviewSession | null>(null)
  const [deletingPreview, setDeletingPreview] = useState(false)
  const [deletePreviewError, setDeletePreviewError] = useState('')
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null)
  const foldedResidentGroups = useMemo(() => new Set(sidebar.foldedResidentGroups), [sidebar.foldedResidentGroups])
  const foldedAgents = useMemo(() => new Set(sidebar.foldedAgents), [sidebar.foldedAgents])
  const expandedIdleParents = useMemo(() => new Set(sidebar.expandedIdleParents), [sidebar.expandedIdleParents])
  const collapsedActiveParents = useMemo(() => new Map(sidebar.collapsedActiveParents), [sidebar.collapsedActiveParents])
  const { unresolvedExpanded = true, archivedExpanded = false } = sidebar
  const [contextMenu, setContextMenu] = useState<RailContextMenu | null>(null)
  const { railWidth, resizing, commitRailWidth, startResize, handleResizerKeyDown } = useRailResize(collapsed, onSidebarChange ? {
    width: sidebar.width ?? RAIL_DEFAULT_WIDTH,
    onChange: width => setSidebar(prev => ({ ...prev, width })),
  } : undefined)
  const searchInput = useRef<HTMLInputElement>(null)
  const pendingSearchFocusRef = useRef(false)
  const statusId = useId()

  useEffect(() => {
    if (!collapsed && pendingSearchFocusRef.current) {
      pendingSearchFocusRef.current = false
      searchInput.current?.focus({ preventScroll: true })
    }
  }, [collapsed])

  const query = search.trim().toLowerCase()
  const hasQuery = query.length > 0
  const visibleProjects = projects.filter((item) => !item.isPersonal && item.id !== 'personal')
  const projectMap = new Map(visibleProjects.map((item) => [item.id, item]))
  const visibleMachines = machines.filter((machine) => !machine.revoked)
  const machineMap = new Map(visibleMachines.map((item) => [item.id, item]))
  const allSessionsById = new Map(sessions.map((item) => [item.id, item]))

  // A project session can arrive before its project list refresh. Keep its ownership intact.
  const projectGroupId = (session: Session) => showProjects && session.projectId !== 'personal' ? session.projectId : undefined

  const selectedSession = selected?.kind === 'session' ? allSessionsById.get(selected.sessionId) : undefined
  const selectedProjectId =
    selected?.kind === 'project' || selected?.kind === 'new'
      ? selected.projectId
      : selectedSession && projectGroupId(selectedSession)
  const selectedMachineId =
    selected?.kind === 'session'
      ? (selectedSession && !projectGroupId(selectedSession) ? selectedSession.machineId : undefined)
      : selected?.kind === 'machines' || selected?.kind === 'machine'
        ? selected.machineId
        : undefined

  function openContextMenu(event: ReactMouseEvent<HTMLElement>, label: string, items: ActionMenuItem[]) {
    if (items.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      label,
      items,
      host: event.currentTarget.closest('dialog') ?? document.body,
    })
  }

  function sessionMatches(session: Session, machine?: Machine): boolean {
    if (!hasQuery) return true
    const matched = machine?.harnesses.find((item) => item.id === session.harnessId)
    const harnessName = matched?.name ?? ''
    const harnessDisplay = matched ? harnessLabel(matched, machine?.harnesses ?? []) : ''
    const projectName = session.projectId ? (projectMap.get(session.projectId)?.name ?? '') : ''
    return `${session.title} ${session.harnessId} ${harnessName} ${harnessDisplay} ${session.cwd} ${projectName}`.toLowerCase().includes(query)
  }

  // A delegated session may belong to a legacy Case worker without carrying caseId itself.
  function isVisibleRegularSession(session: Session) {
    if (session.caseId) return false
    if (!session.parentSessionId) return true
    const visited = new Set([session.id])
    let parent = allSessionsById.get(session.parentSessionId)
    while (parent && !visited.has(parent.id)) {
      if (parent.caseId) return false
      visited.add(parent.id)
      parent = parent.parentSessionId ? allSessionsById.get(parent.parentSessionId) : undefined
    }
    return true
  }

  // The overview is ordered by last activity. Keep siblings in the tree stable
  // as streamed events update their timestamps, including simultaneous starts.
  const activeSessions = sessions
    .filter((session) => !session.archivedAt && isVisibleRegularSession(session))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  const archivedSessions = sessions.filter((session) => Boolean(session.archivedAt) && isVisibleRegularSession(session))

  const isSiteAdmin = Boolean(user?.isSiteAdmin)
  const systemAgents = !isLegacy && isSiteAdmin ? residentAgents.filter((agent) => agent.scope === 'system') : []
  const personalAgents = !isLegacy ? residentAgents.filter((agent) => agent.scope === 'personal') : []
  const agentsById = new Map(residentAgents.map(agent => [agent.id, agent]))
  const projectAgentsByProject = new Map<string, ResidentAgent[]>()
  if (!isLegacy) {
    for (const agent of residentAgents) {
      if (agent.scope === 'project' && agent.projectId && projectMap.has(agent.projectId)) {
        const list = projectAgentsByProject.get(agent.projectId) ?? []
        list.push(agent)
        projectAgentsByProject.set(agent.projectId, list)
      }
    }
  }

  const visibleResidentAgents: ResidentAgent[] = [
    ...systemAgents,
    ...personalAgents,
    ...(showProjects ? [...projectAgentsByProject.values()].flat() : []),
  ]

  // Align each ResidentAgent with any live unarchived session carrying residentAgentId
  // (e.g., lazily spawned by backend message routes or rolled over remotely before residentAgents refreshes).
  const residentHistory = new Map<string, Session[]>()
  for (const s of allSessionsById.values()) {
    if (!s.residentAgentId) continue
    const list = residentHistory.get(s.residentAgentId) ?? []
    list.push(s)
    residentHistory.set(s.residentAgentId, list)
  }
  const liveSessionsByResidentId = new Map<string, Session[]>()
  for (const session of activeSessions) {
    if (!session.residentAgentId) continue
    const list = liveSessionsByResidentId.get(session.residentAgentId) ?? []
    list.push(session)
    liveSessionsByResidentId.set(session.residentAgentId, list)
  }

  const effectiveSessionByAgentId = new Map<string, { session?: Session; sessionId?: string; epoch: number }>()
  const activeSessionToAgentId = new Map<string, string>()
  for (const agent of visibleResidentAgents) {
    const liveCandidates = liveSessionsByResidentId.get(agent.id) ?? []
    const newestLive = [...liveCandidates].sort((a, b) => {
      const epochDiff = (b.residentEpoch ?? 0) - (a.residentEpoch ?? 0)
      if (epochDiff !== 0) return epochDiff
      return b.updatedAt.localeCompare(a.updatedAt)
    })[0]
    const configuredSession = agent.activeSessionId ? allSessionsById.get(agent.activeSessionId) : undefined
    const resolvedSession = currentResidentSession(agent, configuredSession, newestLive)
    const resolvedSessionId = resolvedSession?.id ?? agent.activeSessionId
    const resolvedEpoch = Math.max(agent.epoch, resolvedSession?.residentEpoch ?? 0)
    effectiveSessionByAgentId.set(agent.id, {
      session: resolvedSession,
      sessionId: resolvedSessionId,
      epoch: resolvedEpoch,
    })
    if (resolvedSessionId) activeSessionToAgentId.set(resolvedSessionId, agent.id)
    if (agent.activeSessionId) activeSessionToAgentId.set(agent.activeSessionId, agent.id)
    for (const candidate of liveCandidates) {
      activeSessionToAgentId.set(candidate.id, agent.id)
    }
  }

  const claimedByResidentSessionIds = new Set<string>(activeSessionToAgentId.keys())
  const childSessionsByAgentId = new Map<string, Session[]>()
  for (const session of activeSessions) {
    if (activeSessionToAgentId.has(session.id)) continue
    const visited = new Set<string>([session.id])
    let cursor = session.parentSessionId
    let ownerAgentId: string | undefined
    while (cursor) {
      if (visited.has(cursor)) break
      visited.add(cursor)
      const matchedAgent = activeSessionToAgentId.get(cursor)
      if (matchedAgent) {
        ownerAgentId = matchedAgent
        break
      }
      cursor = allSessionsById.get(cursor)?.parentSessionId
    }
    if (ownerAgentId) {
      claimedByResidentSessionIds.add(session.id)
      const list = childSessionsByAgentId.get(ownerAgentId) ?? []
      list.push(session)
      childSessionsByAgentId.set(ownerAgentId, list)
    }
  }

  const projectCoordinatorIds = new Set<string>()
  function residentAgentSelfMatches(agent: ResidentAgent): boolean {
    if (!hasQuery) return true
    if (projectCoordinatorIds.has(agent.id) && '项目总控'.includes(query)) return true
    const activeSession = effectiveSessionByAgentId.get(agent.id)?.session
    const activeMatches = activeSession ? sessionMatches(activeSession, machineMap.get(activeSession.machineId)) : false
    if (activeMatches) return true
    return `${agent.name} ${agent.description ?? ''} ${agent.roleKind} ${residentAgentRoleKindLabels[agent.roleKind]}`.toLowerCase().includes(query)
  }

  function filterResidentTree(nodes: readonly ResidentAgentTreeNode[]): ResidentAgentTreeNode[] {
    if (!hasQuery) return [...nodes]
    const out: ResidentAgentTreeNode[] = []
    for (const node of nodes) {
      const filteredChildren = filterResidentTree(node.children)
      const childSessions = childSessionsByAgentId.get(node.agent.id) ?? []
      const hasMatchingChildSession = childSessions.some((session) => sessionMatches(session, machineMap.get(session.machineId)))
      if (residentAgentSelfMatches(node.agent) || filteredChildren.length > 0 || hasMatchingChildSession) {
        out.push({
          ...node,
          children: filteredChildren.length > 0 ? filteredChildren : node.children,
        })
      }
    }
    return out
  }

  const systemAgentTree = filterResidentTree(buildResidentAgentTree(systemAgents))
  const personalAgentTree = filterResidentTree(buildResidentAgentTree(personalAgents))
  const showSystemResidentGroup =
    !isLegacy &&
    isSiteAdmin &&
    (hasQuery
      ? systemAgentTree.length > 0 || '系统守护'.includes(query)
      : systemAgents.length > 0 || Boolean(onCreateResidentAgent))
  const showPersonalResidentGroup =
    !isLegacy &&
    Boolean(user) &&
    (hasQuery
      ? personalAgentTree.length > 0 || '我的分身'.includes(query)
      : personalAgents.length > 0 || Boolean(onCreateResidentAgent))

  function previewSessionMatches(item: PreviewSession): boolean {
    if (!hasQuery) return true
    const projectName = item.projectId ? (projectMap.get(item.projectId)?.name ?? '') : ''
    const machineName = item.machineId ? (machineMap.get(item.machineId)?.name ?? '') : ''
    return `${item.title} ${item.url ?? ''} ${item.assetName ?? ''} ${item.workspacePath ?? ''} ${projectName} ${machineName}`.toLowerCase().includes(query)
  }

  const projectPreviewsByProject = new Map<string, PreviewSession[]>()
  const machinePreviewsByMachine = new Map<string, PreviewSession[]>()
  const personalPreviews: PreviewSession[] = []
  if (!isLegacy) {
    for (const item of previewSessions) {
      if (item.scope === 'project' && item.projectId && projectMap.has(item.projectId)) {
        const list = projectPreviewsByProject.get(item.projectId) ?? []
        list.push(item)
        projectPreviewsByProject.set(item.projectId, list)
      } else if (item.scope === 'machine' && item.machineId && machineMap.has(item.machineId)) {
        const list = machinePreviewsByMachine.get(item.machineId) ?? []
        list.push(item)
        machinePreviewsByMachine.set(item.machineId, list)
      } else {
        personalPreviews.push(item)
      }
    }
  }
  const visiblePersonalPreviews = hasQuery ? personalPreviews.filter(previewSessionMatches) : personalPreviews
  const showPersonalPreviewGroup = !isLegacy && Boolean(user) && visiblePersonalPreviews.length > 0

  const unresolvedSessions = activeSessions.filter((session) => {
    const id = projectGroupId(session)
    return id && !projectMap.has(id) && !claimedByResidentSessionIds.has(session.id)
      && sessionMatches(session, machineMap.get(session.machineId))
  })
  // A machine is a second entry point for project sessions, including delegated work.
  // Keep sessions with missing project metadata in the unresolved group until it arrives.
  const machineScopedSessions = activeSessions.filter((session) => {
    const id = projectGroupId(session)
    return id ? projectMap.has(id) : !claimedByResidentSessionIds.has(session.id)
  })
  const orphanSessions = machineScopedSessions.filter(
    (session) => !projectGroupId(session) && !machineMap.has(session.machineId) && sessionMatches(session),
  )
  const visibleMachineGroups = visibleMachines.flatMap((machine) => {
    const machinePreviews = machinePreviewsByMachine.get(machine.id) ?? []
    const matchingPreviews = hasQuery ? machinePreviews.filter(previewSessionMatches) : machinePreviews
    const machineSessions = machineScopedSessions.filter((session) => session.machineId === machine.id)
    const matchingSessions = hasQuery ? machineSessions.filter((session) => sessionMatches(session, machine)) : machineSessions
    const machineNameMatches = hasQuery && machine.name.toLowerCase().includes(query)
    if (hasQuery && !machineNameMatches && matchingSessions.length === 0 && matchingPreviews.length === 0) return []
    return [{
      machine,
      previewSessions: hasQuery ? (matchingPreviews.length > 0 ? matchingPreviews : machinePreviews) : machinePreviews,
      sessions: hasQuery ? (matchingSessions.length > 0 ? matchingSessions : machineSessions) : machineSessions,
    }]
  })
  const visibleProjectGroups = visibleProjects.flatMap((project) => {
    const projectAgents = projectAgentsByProject.get(project.id) ?? []
    const projectAgentTree = buildResidentAgentTree(projectAgents)
    // Resolve the first root router before filtering, so search cannot promote a different router.
    const coordinator = projectAgentTree.find(({ agent }) => !agent.parentAgentId && agent.roleKind === 'router')
    if (coordinator) projectCoordinatorIds.add(coordinator.agent.id)
    const matchingAgentTree = filterResidentTree(projectAgentTree)
    const projectPreviews = projectPreviewsByProject.get(project.id) ?? []
    const matchingPreviews = hasQuery ? projectPreviews.filter(previewSessionMatches) : projectPreviews
    const projectSessions = activeSessions.filter(
      (session) => session.projectId === project.id && !claimedByResidentSessionIds.has(session.id),
    )
    const matchingSessions = hasQuery
      ? projectSessions.filter((session) => sessionMatches(session, machineMap.get(session.machineId)))
      : projectSessions
    const projectNameMatches = hasQuery && project.name.toLowerCase().includes(query)
    if (hasQuery && !projectNameMatches && matchingSessions.length === 0 && matchingAgentTree.length === 0 && matchingPreviews.length === 0) return []
    return [{
      project,
      previewSessions: hasQuery ? (matchingPreviews.length > 0 ? matchingPreviews : projectPreviews) : projectPreviews,
      agentTree: hasQuery ? (matchingAgentTree.length > 0 ? matchingAgentTree : projectAgentTree) : projectAgentTree,
      sessions: hasQuery ? (matchingSessions.length > 0 ? matchingSessions : projectSessions) : projectSessions,
    }]
  })
  const visibleArchivedSessions = hasQuery
    ? archivedSessions.filter((session) => {
        const machine = machineMap.get(session.machineId)
        return sessionMatches(session, machine) || Boolean(machine && machine.name.toLowerCase().includes(query))
      })
    : archivedSessions
  const showArchivedSection = !collapsed && showArchived && (hasQuery ? visibleArchivedSessions.length > 0 : archivedSessions.length > 0)
  const isArchivedOpen = hasQuery || archivedExpanded
  const remoteActive = Boolean(remote && remote.enabled && remote.api?.currentUser && !remote.api.hasLegacyCredential)
  const remoteQuery = search.trim().toLocaleLowerCase()
  const remoteMatches = remote && remoteActive
    ? remote.devices.filter((device) => {
        if (`${device.name} ${device.endpoint}`.toLocaleLowerCase().includes(remoteQuery)) return true
        if (remote.sessions.some((session) => session.deviceId === device.id && [session.title, remoteSessionLabel(session)].join(' ').toLocaleLowerCase().includes(remoteQuery))) return true
        if (device.type === 'kubernetes') {
          const namespaces = remote.queries[remoteQueryKey(device.id, 'namespaces')]?.result?.namespaces ?? []
          return namespaces.some((ns) =>
            ns.name.toLocaleLowerCase().includes(remoteQuery) ||
            Boolean(remote.queries[remoteQueryKey(device.id, 'workloads', ns.name)]?.result?.workloads?.some((w) => w.name.toLocaleLowerCase().includes(remoteQuery))),
          )
        }
        return false
      })
    : []
  const enabledMatchCount =
    (showSystemResidentGroup ? Math.max(1, systemAgentTree.length) : 0) +
    (showPersonalResidentGroup ? Math.max(1, personalAgentTree.length) : 0) +
    (showPersonalPreviewGroup ? visiblePersonalPreviews.length : 0) +
    (showProjects ? visibleProjectGroups.length + unresolvedSessions.length : 0) +
    (showMachines ? visibleMachineGroups.length + orphanSessions.length + remoteMatches.length : 0) +
    (showArchived ? visibleArchivedSessions.length : 0)
  const noSearchResults = hasQuery && enabledMatchCount === 0

  function toggleGroup(field: 'foldedProjects' | 'foldedMachines' | 'foldedResidentGroups' | 'foldedAgents' | 'foldedDevices' | 'expandedClusters', id: string) {
    setSidebar(prev => {
      const next = new Set(prev[field])
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return { ...prev, [field]: [...next] }
    })
  }

  function toggleArchived() {
    setSidebar(prev => ({ ...prev, archivedExpanded: !prev.archivedExpanded }))
  }

  function canManageResidentAgent(agent: ResidentAgent): boolean {
    if (agent.scope === 'system') return isSiteAdmin
    if (agent.scope === 'personal') return !user?.id || !agent.ownerId || agent.ownerId === user.id
    const project = agent.projectId ? projectMap.get(agent.projectId) : undefined
    return Boolean(project && canManageProject(project.myRole))
  }

  function openResidentAgent(agent: ResidentAgent, placement?: OpenPlacement) {
    const resolved = effectiveSessionByAgentId.get(agent.id)
    const effectiveAgent: ResidentAgent =
      resolved && (resolved.sessionId !== agent.activeSessionId || resolved.epoch !== agent.epoch)
        ? { ...agent, ...(resolved.sessionId ? { activeSessionId: resolved.sessionId } : {}), epoch: resolved.epoch }
        : agent
    if (onOpenResidentAgent) {
      onOpenResidentAgent(effectiveAgent, placement)
    } else if (effectiveAgent.activeSessionId) {
      onOpen({ kind: 'session', sessionId: effectiveAgent.activeSessionId }, placement)
    }
  }

  function canSetResident(session: Session, canControl: boolean): boolean {
    return !isLegacy && canBindResident(session, canControl, user?.id, machineMap.get(session.machineId),
      session.projectId ? projectMap.get(session.projectId) : undefined)
  }

  function residentManagementItems(session: Session, eligible: boolean): ActionMenuItem[] {
    const agent = session.residentAgentId ? agentsById.get(session.residentAgentId) : undefined
    if (!onSetResidentManagement || isLegacy || !canChangeResidentManagement(session, eligible, user?.id, agent)) return []
    return [{
      id: 'resident-management',
      label: session.residentManagement ? '撤销分身管理权限' : '允许管理分身…',
      icon: <Shield size={13} />,
      onSelect: () => setManagementTarget(session),
    }]
  }

  function residentAgentMenuItems(agent: ResidentAgent): ActionMenuItem[] {
    const canManage = canManageResidentAgent(agent)
    const canOpen = Boolean(onOpenResidentAgent || agent.activeSessionId)
    const openItems: ActionMenuItem[] = canOpen
      ? [
          { id: 'open', label: '打开对话', icon: <MessageSquare size={13} />, onSelect: () => openResidentAgent(agent) },
          { id: 'tab', label: '在新工作区打开', icon: <Plus size={13} />, onSelect: () => openResidentAgent(agent, 'tab') },
          {
            id: 'split',
            label: '分屏打开',
            icon: <Columns2 size={13} />,
            children: [
              { id: 'right', label: '在右侧打开', icon: <PanelRightOpen size={13} />, onSelect: () => openResidentAgent(agent, 'right') },
              { id: 'left', label: '在左侧分屏打开', icon: <PanelLeftOpen size={13} />, onSelect: () => openResidentAgent(agent, 'left') },
              { id: 'bottom', label: '在下方打开', icon: <PanelBottomOpen size={13} />, onSelect: () => openResidentAgent(agent, 'bottom') },
              { id: 'top', label: '在上方分屏打开', icon: <PanelTopOpen size={13} />, onSelect: () => openResidentAgent(agent, 'top') },
            ],
          },
        ]
      : []
    const manageItems: ActionMenuItem[] = !canManage
      ? []
      : [
          ...(onEditResidentAgent
            ? [{
                id: 'edit',
                label: '配置分身',
                icon: <Pencil size={13} />,
                dividerBefore: openItems.length > 0,
                onSelect: () => onEditResidentAgent(agent),
              }]
            : []),
          ...(onRolloverResidentAgent
            ? [{
                id: 'rollover',
                label: '开启新对话',
                icon: <RefreshCw size={13} />,
                onSelect: () => onRolloverResidentAgent(agent),
              }]
            : []),
          ...(onToggleResidentAgentEnabled
            ? [{
                id: 'toggle-enabled',
                label: agent.enabled ? '暂停自动唤醒' : '恢复自动唤醒',
                icon: agent.enabled ? <Pause size={13} /> : <Play size={13} />,
                onSelect: () => onToggleResidentAgentEnabled(agent, !agent.enabled),
              }]
            : []),
          ...(onDeleteResidentAgent
            ? [{
                id: 'delete',
                label: '移除分身',
                icon: <Trash2 size={13} />,
                danger: true,
                dividerBefore: true,
                onSelect: () => onDeleteResidentAgent(agent),
              }]
            : []),
        ]
    const current = effectiveSessionByAgentId.get(agent.id)
    const currentId = current?.sessionId
    const history = (residentHistory.get(agent.id) ?? []).filter(s => s.id !== currentId)
      .sort((a, b) => (b.residentEpoch ?? 0) - (a.residentEpoch ?? 0))
    if (history.length) openItems.push({
      id: 'history',
      label: '历史对话',
      icon: <Archive size={13} />,
      children: history.map(s => ({
        id: s.id,
        label: `第 ${s.residentEpoch ?? '?'} 次 · ${s.createdAt.slice(0, 10)} · ${s.title}`,
        onSelect: () => onOpen({ kind: 'session', sessionId: s.id }),
      })),
    })
    const session = current?.session
    const managementItems = session?.residentAgentId === agent.id
      ? residentManagementItems(session, canSetResident(session, canControlSession?.(session) ?? true))
      : []
    return [...openItems, ...managementItems, ...manageItems]
  }

  function renderResidentAgentNode(node: ResidentAgentTreeNode, keyPrefix: string): ReactNode {
    const { agent, children } = node
    const isCoordinator = projectCoordinatorIds.has(agent.id)
    const roleLabel = isCoordinator ? '项目总控' : residentAgentRoleKindLabels[agent.roleKind]
    const resolved = effectiveSessionByAgentId.get(agent.id)
    const activeSession = resolved?.session
    const effectiveSessionId = resolved?.sessionId
    const childSessions = childSessionsByAgentId.get(agent.id) ?? []
    const visibleChildSessions = hasQuery
      ? childSessions.filter((session) => sessionMatches(session, machineMap.get(session.machineId)))
      : childSessions
    const effectiveChildSessions = hasQuery && visibleChildSessions.length > 0 ? visibleChildSessions : childSessions
    const hasNested = children.length > 0 || effectiveChildSessions.length > 0
    const isExpanded = hasQuery ? true : !foldedAgents.has(agent.id)
    const isSelected = Boolean(
      selected?.kind === 'session' &&
        ((effectiveSessionId && selected.sessionId === effectiveSessionId) ||
          (agent.activeSessionId && selected.sessionId === agent.activeSessionId)),
    )
    const unread = Boolean(activeSession && unreadSessionIds?.has(activeSession.id))
    const isHibernated = Boolean(
      activeSession
        ? activeSession.hibernated ||
            (agent.activeSessionStatus === 'hibernated' &&
              activeSession.status !== 'running' &&
              activeSession.status !== 'opening' &&
              activeSession.status !== 'waiting_permission')
        : agent.activeSessionStatus === 'hibernated',
    )
    const descId = `${statusId}-${keyPrefix}-agent-${encodeURIComponent(agent.id)}`
    const menuItems = residentAgentMenuItems(agent)
    const isCircuitBroken = Boolean(agent.circuitBroken || activeSession?.circuitBroken)
    const accountHeld = activeSession?.accountFailureHold && activeSession.status === 'idle'
    const statusSummary = accountHeld ? '账号受限' : isCircuitBroken
      ? '已熔断'
      : isHibernated
        ? '休眠'
        : activeSession
          ? statusNames[activeSession.status]
          : agent.activeSessionStatus && agent.activeSessionStatus in statusNames
            ? statusNames[agent.activeSessionStatus as keyof typeof statusNames]
            : '待命'

    return (
      <NavTreeItem
        key={agent.id}
        nodeKey={`${keyPrefix}:agent:${agent.id}`}
        label={agent.name}
        ariaLabel={agent.name}
        ariaDescribedBy={descId}
        icon={isCoordinator ? <Network size={14} aria-hidden="true" /> : <ResidentRoleIcon roleKind={agent.roleKind} size={14} />}
        selected={isSelected}
        muted={!agent.enabled}
        onSelect={() => openResidentAgent(agent)}
        onContextMenu={(event) => openContextMenu(event, `${agent.name} 操作`, menuItems)}
        expandable={hasNested}
        expanded={isExpanded}
        expandToggleDisabled={hasQuery}
        expandLabel={hasNested ? `${isExpanded ? '收起' : '展开'} ${agent.name}` : undefined}
        onToggle={hasNested ? () => toggleGroup('foldedAgents', agent.id) : undefined}
        groupLabel={hasNested ? `${agent.name} 的下级分身与子会话` : undefined}
        meta={
          <>
            {activeSession ? <SessionActivity status={activeSession.status} accountFailureHold={accountHeld} unread={unread} tooltip={false} /> : null}
            {isCircuitBroken && !accountHeld ? (
              <span className="resident-alert-tag is-broken">已熔断</span>
            ) : null}
            {agent.enabled && isHibernated && !isCircuitBroken && !accountHeld ? (
              <span className="resident-hibernated-tag" aria-hidden="true">休眠</span>
            ) : null}
            {!agent.enabled ? <span className="resident-paused-tag" aria-hidden="true">已暂停</span> : null}
            <span className="sr-only" id={descId}>
              {roleLabel} · {agent.enabled ? `状态：${statusSummary}` : '已暂停'}{unread ? ' · 有未读结果' : ''}
            </span>
          </>
        }
        actions={
          menuItems.length > 0 ? (
            <ActionMenu
              label={`${agent.name} 操作`}
              showTooltip={false}
              items={menuItems}
            />
          ) : undefined
        }
      >
        {children.map((child) => renderResidentAgentNode(child, keyPrefix))}
        {effectiveChildSessions.length > 0
          ? renderSessionGroup(effectiveChildSessions, `${keyPrefix}-agent-${agent.id}`, undefined, agent.scope === 'project')
          : null}
      </NavTreeItem>
    )
  }

  function toggleDelegationChildren(parentId: string, currentlyExpanded: boolean, autoActive: boolean, selectedChild: string) {
    setSidebar(prev => {
      const expanded = new Set(prev.expandedIdleParents)
      const collapsed = new Map(prev.collapsedActiveParents)
      if (currentlyExpanded) {
        expanded.delete(parentId)
        if (autoActive) collapsed.set(parentId, selectedChild)
      } else {
        collapsed.delete(parentId)
        expanded.add(parentId)
      }
      return { ...prev, expandedIdleParents: [...expanded], collapsedActiveParents: [...collapsed] }
    })
  }

  function descendantActivity(nodes: readonly SessionTreeNode[], result = { active: false, selectedChild: '' }) {
    for (const { session, children } of nodes) {
      if (selected?.kind === 'session' && selected.sessionId === session.id) {
        result.selectedChild = session.id
        result.active = true
        break
      }
      if (session.status === 'opening' || session.status === 'running' || session.status === 'waiting_permission' || unreadSessionIds?.has(session.id)) result.active = true
      if (children.length) descendantActivity(children, result)
      if (result.selectedChild) break
    }
    return result
  }

  function renderSessionNode(node: SessionTreeNode, keyPrefix: string, machine?: Machine, showMachinePrefix = false): ReactNode {
    const { session, children } = node
    const resolvedMachine = machine ?? machineMap.get(session.machineId)
    const isSelected = selected?.kind === 'session' && selected.sessionId === session.id
    const harness = resolvedMachine?.harnesses.find((item) => item.id === session.harnessId) ?? { id: session.harnessId }
    const unread = unreadSessionIds?.has(session.id)
    const nodeKey = `${keyPrefix}:${session.id}`
    const descId = `${statusId}-${keyPrefix}-${encodeURIComponent(session.id)}`
    const hasChildren = children.length > 0
    const menuItems = sessionMenuItems(session)

    const { active, selectedChild } = descendantActivity(children)
    // Explicitly folded active branches stay put as work progresses. Navigating
    // to a different descendant still reveals its path.
    const foldedAt = collapsedActiveParents.get(nodeKey)
    const isExpanded = hasQuery || expandedIdleParents.has(nodeKey) ||
      (active && (foldedAt === undefined || Boolean(selectedChild && selectedChild !== foldedAt)))

    return (
      <NavTreeItem
        key={session.id}
        nodeKey={nodeKey}
        label={session.title}
        ariaLabel={session.title}
        ariaDescribedBy={descId}
        icon={<HarnessIcon harness={harness} size={14} />}
        selected={isSelected}
        onSelect={() => onOpen({ kind: 'session', sessionId: session.id })}
        onContextMenu={(event) => openContextMenu(event, `${session.title} 操作`, menuItems)}
        draggable={Boolean(onSessionDragStart)}
        onDragStart={(event) => onSessionDragStart?.(event, session)}
        onDragEnd={onSessionDragEnd}
        expandable={hasChildren}
        expanded={isExpanded}
        expandToggleDisabled={hasQuery}
        expandLabel={
          hasChildren
            ? (isExpanded
                ? `收起 ${session.title} 的 ${children.length} 个子会话`
                : `展开 ${session.title} 的 ${children.length} 个子会话`)
            : undefined
        }
        onToggle={hasChildren ? () => toggleDelegationChildren(nodeKey, isExpanded, active, selectedChild) : undefined}
        groupLabel={hasChildren ? `${session.title} 的子会话` : undefined}
        meta={
          <>
            {hasChildren ? <span className="nav-tree-count" aria-hidden="true">{children.length}</span> : null}
            <SessionQuestionMark sessionId={session.id} />
            <SessionActivity status={session.status} accountFailureHold={session.accountFailureHold} unread={unread} tooltip={false} reserveSpace={hasChildren} />
            <span className="sr-only" id={descId}>状态：{session.accountFailureHold && session.status === 'idle' ? '账号受限' : statusNames[session.status]}{unread ? ' · 有未读结果' : ''}</span>
          </>
        }
        actions={
          <ActionMenu
            label={`${session.title} 打开方式`}
            showTooltip={false}
            items={menuItems}
          />
        }
      >
        {hasChildren ? children.map((child) => renderSessionNode(child, `${keyPrefix}-child`, machine, showMachinePrefix)) : null}
      </NavTreeItem>
    )
  }

  function renderSessionGroup(groupSessions: readonly Session[], keyPrefix: string, machine?: Machine, showMachinePrefix = false) {
    return groupSessionTree(groupSessions, allSessionsById).map((node) =>
      renderSessionNode(node, keyPrefix, machine, showMachinePrefix),
    )
  }

  function expandAndFocusSearch() {
    pendingSearchFocusRef.current = true
    onCollapse?.()
    requestAnimationFrame(() => searchInput.current?.focus({ preventScroll: true }))
  }

  function sessionMenuItems(session: Session): ActionMenuItem[] {
    const canControl = canControlSession ? canControlSession(session) : true
    const eligible = canSetResident(session, canControl)
    const archiveItems: ActionMenuItem[] = !canControl
      ? []
      : session.archivedAt
        ? [
            ...(onUnarchiveSession ? [{ id: 'unarchive', label: '取消归档', icon: <ArchiveRestore size={13} />, dividerBefore: true, onSelect: () => onUnarchiveSession(session) }] : []),
            ...(onDeleteSession ? [{
              id: 'delete',
              label: isBusySession(session) ? '永久删除（进行中）' : '永久删除',
              icon: <Trash2 size={13} />,
              danger: true,
              dividerBefore: !onUnarchiveSession,
              disabled: isBusySession(session),
              onSelect: () => onDeleteSession(session),
            }] : []),
          ]
        : (onArchiveSession ? [{
            id: 'archive',
            ...sessionArchiveAction(session),
            icon: <Archive size={13} />,
            dividerBefore: true,
            onSelect: () => onArchiveSession(session),
          }] : [])
    return [
      { id: 'tab', label: '在新工作区打开', icon: <Plus size={13} />, onSelect: () => onOpen({ kind: 'session', sessionId: session.id }, 'tab') },
      ...(onCreateResidentAgent && !session.residentAgentId && eligible ? [{
          id: 'bind-resident',
          label: '设为分身',
          icon: <Bot size={13} />,
          onSelect: () => onCreateResidentAgent({ scope: session.projectId ? 'project' : 'personal', projectId: session.projectId, bindSession: session }),
        }] : []),
      ...residentManagementItems(session, eligible),
      {
        id: 'split',
        label: '分屏打开',
        icon: <Columns2 size={13} />,
        children: [
          { id: 'right', label: '在右侧打开', icon: <PanelRightOpen size={13} />, onSelect: () => onOpen({ kind: 'session', sessionId: session.id }, 'right') },
          { id: 'left', label: '在左侧分屏打开', icon: <PanelLeftOpen size={13} />, onSelect: () => onOpen({ kind: 'session', sessionId: session.id }, 'left') },
          { id: 'bottom', label: '在下方打开', icon: <PanelBottomOpen size={13} />, onSelect: () => onOpen({ kind: 'session', sessionId: session.id }, 'bottom') },
          { id: 'top', label: '在上方分屏打开', icon: <PanelTopOpen size={13} />, onSelect: () => onOpen({ kind: 'session', sessionId: session.id }, 'top') },
        ],
      },
      ...(onPopoutSession ? [{ id: 'popout', label: '在独立窗口打开', icon: <ExternalLink size={13} />, dividerBefore: true, onSelect: () => onPopoutSession(session.id) }] : []),
      ...(canControl && !session.archivedAt && onHandoffSession ? [{ id: 'handoff', label: '交接到新会话…', icon: <ArrowRightLeft size={13} />, dividerBefore: !onPopoutSession, onSelect: () => onHandoffSession(session) }] : []),
      ...archiveItems,
    ]
  }

  function canCreateOnMachine(machine: Machine): boolean {
    if (isLegacy || !onCreatePreviewSession || machine.revoked) return false
    return !machine.ownerId || !user?.id || machine.ownerId === user.id
  }

  function canEditPreviewSession(item: PreviewSession): boolean {
    if (isLegacy) return false
    if (item.scope === 'personal' || item.scope === 'machine') return !user?.id || item.ownerId === user.id
    const project = item.projectId ? projectMap.get(item.projectId) : undefined
    return Boolean(project && canCreateProjectSession(project.myRole))
  }

  function openPreviewSession(item: PreviewSession, placement?: OpenPlacement) {
    const activeSessionId = placement && placement !== 'tab' && selected?.kind === 'session' ? selected.sessionId : undefined
    onOpen(createPreviewSessionResource(item.id, activeSessionId), placement)
  }

  function canAcceptPreviewDrop(event: DragEvent<HTMLElement>): boolean {
    const types = Array.from(event.dataTransfer?.types ?? [])
    return types.includes('Files') || types.includes('text/uri-list') || types.includes('text/plain') || hasWorkspaceDragType(event.dataTransfer)
  }

  async function handleTargetDrop(event: DragEvent<HTMLElement>, target: PreviewLauncherTarget) {
    event.preventDefault()
    event.stopPropagation()
    setDropTargetKey(null)
    if (!onCreatePreviewSession || !api) return
    const projectId = target.scope === 'project' ? target.project.id : undefined
    const machineId = target.scope === 'machine' ? target.machine.id : undefined

    const paneRes = resolveDroppedPaneResource?.(event)
    if (paneRes) {
      try {
        if (paneRes.kind === 'attachment') {
          const created = await onCreatePreviewSession({
            scope: target.scope,
            ...(projectId ? { projectId } : {}),
            ...(machineId ? { machineId } : {}),
            sourceKind: 'asset',
            assetId: paneRes.assetId,
          })
          openPreviewSession(created)
          toast.success(`已添加 Preview Session「${created.title}」`)
        } else if (paneRes.kind === 'website') {
          const addr = websiteAddress(paneRes, api.identityKey)
          if (!addr) {
            toast.warning('该临时网页预览无可用地址，请通过 + 按钮输入 URL 创建。')
            return
          }
          const created = await onCreatePreviewSession({
            scope: target.scope,
            ...(projectId ? { projectId } : {}),
            ...(machineId ? { machineId } : {}),
            sourceKind: 'url',
            url: addr,
            title: defaultPreviewUrlTitle(addr),
          })
          openPreviewSession(created)
          toast.success(`已添加 Preview Session「${created.title}」`)
        }
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
      return
    }
    if (hasWorkspaceDragType(event.dataTransfer)) return

    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length > 0) {
      try {
        const created = await uploadFilesAsPreviewSessions({
          api,
          files,
          scope: target.scope,
          projectId,
          machineId,
          createPreviewSession: onCreatePreviewSession,
        })
        const last = created[created.length - 1]
        if (last) {
          openPreviewSession(last)
          toast.success(created.length > 1 ? `已添加 ${created.length} 个 Preview Session` : `已添加 Preview Session「${last.title}」`)
        }
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
      return
    }

    const droppedUrl = extractDroppedHttpUrl(event.dataTransfer)
    if (droppedUrl) {
      try {
        const created = await onCreatePreviewSession({
          scope: target.scope,
          ...(projectId ? { projectId } : {}),
          ...(machineId ? { machineId } : {}),
          sourceKind: 'url',
          url: droppedUrl,
          title: defaultPreviewUrlTitle(droppedUrl),
        })
        openPreviewSession(created)
        toast.success(`已添加 Preview Session「${created.title}」`)
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
    }
  }

  function previewSessionMenuItems(item: PreviewSession): ActionMenuItem[] {
    const editable = canEditPreviewSession(item)
    return [
      { id: 'open', label: '打开预览', icon: <PreviewSessionIcon session={item} size={13} />, onSelect: () => openPreviewSession(item) },
      { id: 'tab', label: '在新标签打开', icon: <Plus size={13} />, onSelect: () => openPreviewSession(item, 'tab') },
      {
        id: 'split',
        label: '分屏打开',
        icon: <Columns2 size={13} />,
        children: [
          { id: 'right', label: '在右侧打开', icon: <PanelRightOpen size={13} />, onSelect: () => openPreviewSession(item, 'right') },
          { id: 'left', label: '在左侧分屏打开', icon: <PanelLeftOpen size={13} />, onSelect: () => openPreviewSession(item, 'left') },
          { id: 'bottom', label: '在下方打开', icon: <PanelBottomOpen size={13} />, onSelect: () => openPreviewSession(item, 'bottom') },
          { id: 'top', label: '在上方分屏打开', icon: <PanelTopOpen size={13} />, onSelect: () => openPreviewSession(item, 'top') },
        ],
      },
      ...(item.sourceKind === 'url' && item.url
        ? [{
            id: 'external',
            label: '在新浏览器标签页打开',
            icon: <ExternalLink size={13} />,
            dividerBefore: true,
            onSelect: () => {
              const child = window.open(item.url, '_blank', 'noopener,noreferrer')
              if (child) child.opener = null
            },
          }]
        : []),
      ...(editable && item.sourceKind === 'workspace_file' && onSyncPreviewSession
        ? [{
            id: 'sync-file',
            label: '从设备同步最新文件',
            icon: <RefreshCw size={13} />,
            dividerBefore: true,
            onSelect: () => {
              void onSyncPreviewSession(item.id).then(
                () => toast.success(`已同步「${item.title}」最新内容`),
                (caught) => toast.error(errorMessage(caught)),
              )
            },
          }]
        : []),
      ...(editable && onUpdatePreviewSession
        ? [{
            id: 'edit',
            label: '编辑…',
            icon: <Pencil size={13} />,
            dividerBefore: true,
            onSelect: () => setEditingPreviewSession(item),
          }]
        : []),
      ...(editable && onDeletePreviewSession
        ? [{
            id: 'delete',
            label: '移除',
            icon: <Trash2 size={13} />,
            danger: true,
            dividerBefore: !onUpdatePreviewSession,
            onSelect: () => {
              setDeletePreviewError('')
              setDeletePreviewTarget(item)
            },
          }]
        : []),
    ]
  }

  function renderPreviewSessionNode(item: PreviewSession, keyPrefix: string): ReactNode {
    const isSelected = selected?.kind === 'preview-session' && selected.previewSessionId === item.id
    const menuItems = previewSessionMenuItems(item)
    return (
      <NavTreeItem
        key={item.id}
        nodeKey={`${keyPrefix}:preview:${item.id}`}
        label={item.title}
        ariaLabel={item.title}
        icon={<PreviewSessionIcon session={item} size={14} />}
        selected={isSelected}
        onSelect={() => openPreviewSession(item)}
        onContextMenu={(event) => openContextMenu(event, `${item.title} 操作`, menuItems)}
        draggable={Boolean(onPreviewSessionDragStart)}
        onDragStart={(event) => onPreviewSessionDragStart?.(event, item)}
        onDragEnd={onPreviewSessionDragEnd}
        actions={
          <ActionMenu
            label={`${item.title} 操作`}
            showTooltip={false}
            items={menuItems}
          />
        }
      />
    )
  }

  function projectMenuItems(project: Project, isFolded: boolean, allowToggle = true): ActionMenuItem[] {
    return [
      ...(canCreateProjectSession(project.myRole)
        ? [
            {
              id: 'new-session',
              label: '新建 Agent Session',
              icon: <SquarePen size={13} />,
              onSelect: () => onOpen({ kind: 'new', projectId: project.id }, 'tab'),
            },
            ...(onCreatePreviewSession
              ? [{
                  id: 'new-preview',
                  label: '添加 Preview Session…',
                  icon: <Layers size={13} />,
                  onSelect: () => setLauncherTarget({ scope: 'project', project }),
                }]
              : []),
          ]
        : []),
      {
        id: 'open-overview',
        label: '打开项目概览',
        icon: <FolderKanban size={13} />,
        onSelect: () => onOpen({ kind: 'project', projectId: project.id }),
      },
      ...(allowToggle && !hasQuery
        ? [{
            id: 'toggle-fold',
            label: isFolded ? '展开项目列表' : '收起项目列表',
            icon: isFolded ? <ChevronRight size={13} /> : <ChevronDown size={13} />,
            dividerBefore: true,
            onSelect: () => toggleGroup('foldedProjects', project.id),
          }]
        : []),
    ]
  }

  function machineMenuItems(machine: Machine, isFolded: boolean, allowToggle = true): ActionMenuItem[] {
    const isOnline = machine.online && !machine.revoked
    const canStart = isOnline && (machine.kind === 'kubernetes_cluster' || machine.harnesses.some((harness) => harness.available))
    return [
      {
        id: 'new-session',
        label: '新建 Agent Session',
        icon: <SquarePen size={13} />,
        disabled: !canStart,
        onSelect: () => onOpen({ kind: 'new', machineId: machine.id }),
      },
      ...(canCreateOnMachine(machine)
        ? [{
            id: 'new-preview',
            label: '添加 Preview Session…',
            icon: <Layers size={13} />,
            onSelect: () => setLauncherTarget({ scope: 'machine', machine }),
          }]
        : []),
      {
        id: 'open-detail',
        label: '查看机器详情',
        icon: <Monitor size={13} />,
        dividerBefore: true,
        onSelect: () => onOpen({ kind: 'machine', machineId: machine.id }),
      },
      ...(allowToggle && !hasQuery
        ? [{
            id: 'toggle-fold',
            label: isFolded ? '展开会话列表' : '收起会话列表',
            icon: isFolded ? <ChevronRight size={13} /> : <ChevronDown size={13} />,
            dividerBefore: true,
            onSelect: () => toggleGroup('foldedMachines', machine.id),
          }]
        : []),
    ]
  }

  const showCollapsedDivider =
    collapsed &&
    showProjects &&
    visibleProjects.length > 0 &&
    showMachines &&
    (visibleMachines.length > 0 || (remoteActive && Boolean(remote?.devices.length)))

  return (
    <aside
      className={`workspace-rail${collapsed ? ' rail-collapsed' : ''}${resizing ? ' is-resizing' : ''}`}
      style={!collapsed ? ({ '--rail-width': `${railWidth}px` } as CSSProperties) : undefined}
      aria-label="工作区导航"
    >
      <div className="rail-global-actions">
        <Button
          variant="primary"
          className="rail-create-button"
          aria-label="新建对话"
          onClick={() => onOpen({ kind: 'new' })}
        >
          <SquarePen size={15} />
          <span>新建对话</span>
        </Button>

        {!isLegacy ? (
          <Button
            variant="quiet"
            className={`${collapsed ? 'rail-collapsed-icon' : ''}${selected?.kind === 'work-overview' ? ' resource-selected' : ''}`}
            aria-label="工作总览"
            aria-current={selected?.kind === 'work-overview' ? 'page' : undefined}
            onClick={() => onOpen({ kind: 'work-overview' })}
          >
            <LayoutDashboard size={15} aria-hidden="true" />
            {!collapsed ? <span>工作总览</span> : null}
          </Button>
        ) : null}

        {collapsed ? (
          <Button
            variant="quiet"
            className="rail-collapsed-search"
            aria-label="展开并搜索工作区"
            onClick={expandAndFocusSearch}
          >
            <Search size={15} />
          </Button>
        ) : (
          <RailSearch
            ariaLabel="搜索工作区"
            placeholder="搜索机器、项目、会话或目录…"
            value={search}
            onChange={setSearch}
            inputRef={searchInput}
          />
        )}

        {!collapsed ? (
          <div className="rail-filter-bar" role="group" aria-label="工作区显示筛选">
            <div className="rail-filter-toggles">
              <button
                type="button"
                className={`rail-filter-btn${showProjects ? ' is-active' : ''}`}
                aria-label="展示项目"
                aria-pressed={showProjects}
                onClick={() => toggle('projects')}
              >
                <FolderKanban size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`rail-filter-btn${showMachines ? ' is-active' : ''}`}
                aria-label="展示机器"
                aria-pressed={showMachines}
                onClick={() => toggle('machines')}
              >
                <Monitor size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`rail-filter-btn${showArchived ? ' is-active' : ''}`}
                aria-label="展示归档"
                aria-pressed={showArchived}
                onClick={() => toggle('archived')}
              >
                <Archive size={14} aria-hidden="true" />
              </button>
            </div>
            {!isLegacy ? (
              <Button
                variant="quiet"
                className="icon-button rail-filter-action"
                aria-label="新建项目"
                onClick={onNewProject}
              >
                <Plus size={14} />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <RailScrollArea
        viewKey={JSON.stringify([scope, collapsed, query, showProjects, showMachines, showArchived, selected])}
        sessions={sessions}
        unreadSessionIds={unreadSessionIds}
      >
        {collapsed ? (
          <>
            {showProjects ? visibleProjects.map((project) => (
              <button
                key={project.id}
                type="button"
                className={`rail-collapsed-icon${selectedProjectId === project.id ? ' resource-selected' : ''}`}
                aria-label={project.name}
                aria-current={selectedProjectId === project.id ? 'page' : undefined}
                onClick={() => onOpen({ kind: 'new', projectId: project.id })}
                onContextMenu={(event) => openContextMenu(event, `${project.name} 操作`, projectMenuItems(project, false, false))}
              >
                <FolderKanban size={16} aria-hidden="true" />
              </button>
            )) : null}

            {showCollapsedDivider ? <div className="rail-collapsed-divider" aria-hidden="true" /> : null}

            {showMachines ? visibleMachines.map((machine) => {
              const isOnline = machine.online
              const statusLabel = isOnline ? '在线' : '离线'
              return (
                <button
                  key={machine.id}
                  type="button"
                  className={`rail-collapsed-icon${selectedMachineId === machine.id ? ' resource-selected' : ''}`}
                  aria-label={machine.name}
                  aria-current={selectedMachineId === machine.id ? 'page' : undefined}
                  onClick={() => onOpen({ kind: 'machine', machineId: machine.id })}
                  onContextMenu={(event) => openContextMenu(event, `${machine.name} 操作`, machineMenuItems(machine, false, false))}
                >
                  <span className={`machine-node-icon ${isOnline ? 'online' : ''}`}>
                    <MachineIcon os={machine.os} kind={machine.kind} size={16} />
                    <i aria-hidden="true" />
                  </span>
                  <span className="sr-only">{statusLabel}</span>
                </button>
              )
            }) : null}

            {remote && showMachines ? (
              <RemoteResourceTree remote={remote} selected={selected} open={onOpen} drag={onRemoteDragStart} search={search} collapsed expand={onCollapse} />
            ) : null}
          </>
        ) : (
          <>
            {error ? (
              <p className="rail-hint" role="status">工作区同步异常，显示内容可能不是最新。</p>
            ) : null}

            <NavTree label="工作区资源">
              {showSystemResidentGroup ? (
                <NavTreeItem
                  nodeKey="resident:system"
                  emphasis="root"
                  label="系统守护"
                  ariaLabel="系统守护"
                  icon={<Shield size={15} aria-hidden="true" />}
                  expandable={systemAgentTree.length > 0}
                  expanded={hasQuery ? true : !foldedResidentGroups.has('system')}
                  expandToggleDisabled={hasQuery}
                  onToggle={systemAgentTree.length > 0 ? () => toggleGroup('foldedResidentGroups', 'system') : undefined}
                  actions={
                    onCreateResidentAgent ? (
                      <Button
                        variant="quiet"
                        className="icon-button"
                        aria-label="新建系统守护节点"
                        onClick={() => onCreateResidentAgent({ scope: 'system' })}
                      >
                        <Plus size={14} />
                      </Button>
                    ) : undefined
                  }
                >
                  {systemAgentTree.map((node) => renderResidentAgentNode(node, 'system'))}
                </NavTreeItem>
              ) : null}

              {showPersonalResidentGroup ? (
                <NavTreeItem
                  nodeKey="resident:personal"
                  emphasis="root"
                  label="我的分身"
                  ariaLabel="我的分身"
                  icon={<Bot size={15} aria-hidden="true" />}
                  expandable={personalAgentTree.length > 0}
                  expanded={hasQuery ? true : !foldedResidentGroups.has('personal')}
                  expandToggleDisabled={hasQuery}
                  onToggle={personalAgentTree.length > 0 ? () => toggleGroup('foldedResidentGroups', 'personal') : undefined}
                  actions={<>
                    {api && <Button
                      variant="quiet"
                      className="icon-button"
                      aria-label="个人定时任务"
                      onClick={() => setPersonalTimersOpen(true)}
                    >
                      <Clock size={14} />
                    </Button>}
                    {onCreateResidentAgent && <Button
                      variant="quiet"
                      className="icon-button"
                      aria-label="创建分身"
                      onClick={() => onCreateResidentAgent({ scope: 'personal' })}
                    >
                      <Plus size={14} />
                    </Button>}
                  </>}
                >
                  {personalAgentTree.map((node) => renderResidentAgentNode(node, 'personal'))}
                </NavTreeItem>
              ) : null}

              {showPersonalPreviewGroup ? (
                <NavTreeItem
                  nodeKey="previews:personal"
                  emphasis="root"
                  label="个人预览"
                  ariaLabel="个人预览"
                  icon={<Layers size={15} aria-hidden="true" />}
                  expandable
                  expanded={hasQuery ? true : !foldedResidentGroups.has('personal-previews')}
                  expandToggleDisabled={hasQuery}
                  onToggle={() => toggleGroup('foldedResidentGroups', 'personal-previews')}
                  actions={
                    onCreatePreviewSession ? (
                      <Button
                        variant="quiet"
                        className="icon-button"
                        aria-label="添加个人 Preview Session"
                        title="添加个人 Preview Session"
                        onClick={() => setLauncherTarget({ scope: 'personal' })}
                      >
                        <Plus size={14} />
                      </Button>
                    ) : undefined
                  }
                >
                  {visiblePersonalPreviews.map((item) => renderPreviewSessionNode(item, 'personal'))}
                </NavTreeItem>
              ) : null}

              {showProjects ? visibleProjectGroups.map(({ project, previewSessions: projectPreviews, agentTree, sessions: projectMatches }) => {
                const isFolded = hasQuery ? false : foldedProjects.has(project.id)
                const isProjectSelected =
                  (selected?.kind === 'project' && selected.projectId === project.id) ||
                  (selected?.kind === 'new' && selected.projectId === project.id)
                const canCreateInProject = canCreateProjectSession(project.myRole)
                const canDropOnProject = Boolean(onCreatePreviewSession && canCreateInProject)
                const projectDropKey = `project:${project.id}`
                return (
                  <NavTreeItem
                    key={project.id}
                    nodeKey={`project:${project.id}`}
                    groupLabel={`${project.name} 的会话`}
                    emphasis="root"
                    label={project.name}
                    icon={<FolderKanban size={15} aria-hidden="true" />}
                    selected={isProjectSelected}
                    onSelect={() => onOpen({ kind: 'new', projectId: project.id })}
                    onContextMenu={(event) => openContextMenu(event, `${project.name} 操作`, projectMenuItems(project, isFolded))}
                    dropActive={dropTargetKey === projectDropKey}
                    onDragOver={canDropOnProject ? (event) => {
                      if (!canAcceptPreviewDrop(event)) return
                      event.preventDefault()
                      event.stopPropagation()
                      event.dataTransfer.dropEffect = 'copy'
                      if (dropTargetKey !== projectDropKey) setDropTargetKey(projectDropKey)
                    } : undefined}
                    onDragLeave={canDropOnProject ? (event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTargetKey === projectDropKey) {
                        setDropTargetKey(null)
                      }
                    } : undefined}
                    onDrop={canDropOnProject ? (event) => {
                      void handleTargetDrop(event, { scope: 'project', project })
                    } : undefined}
                    expandable
                    expanded={!isFolded}
                    expandToggleDisabled={hasQuery}
                    expandLabel={`${!isFolded ? '收起' : '展开'} ${project.name}`}
                    onToggle={() => toggleGroup('foldedProjects', project.id)}
                    actions={<>
                      {canCreateInProject ? (
                        <ActionMenu
                          label={`在 ${project.name} 新建或引用`}
                          title="新建或引用 Session"
                          showTooltip={false}
                          icon={<Plus size={13} />}
                          items={[
                            {
                              id: 'new-agent',
                              label: '新建 Agent Session',
                              icon: <SquarePen size={13} />,
                              onSelect: () => onOpen({ kind: 'new', projectId: project.id }, 'tab'),
                            },
                            ...(onCreatePreviewSession
                              ? [{
                                  id: 'new-preview',
                                  label: '添加 Preview Session…',
                                  icon: <Layers size={13} />,
                                  onSelect: () => setLauncherTarget({ scope: 'project', project }),
                                }]
                              : []),
                          ]}
                        />
                      ) : null}
                      <Button
                        variant="quiet"
                        className="icon-button"
                        aria-label={`查看 ${project.name} 详情`}
                        onClick={() => onOpen({ kind: 'project', projectId: project.id })}
                      >
                        <SlidersHorizontal size={13} />
                      </Button>
                    </>}
                  >
                    {projectPreviews.length > 0 ? projectPreviews.map((item) => renderPreviewSessionNode(item, `project-${project.id}`)) : null}
                    {agentTree.length > 0 ? agentTree.map((node) => renderResidentAgentNode(node, `project-${project.id}`)) : null}
                    {projectMatches.length > 0 ? renderSessionGroup(projectMatches, `project-${project.id}`, undefined, true) : null}
                  </NavTreeItem>
                )
              }) : null}

              {unresolvedSessions.length > 0 ? (
                <NavTreeItem
                  nodeKey="unresolved-projects"
                  emphasis="root"
                  label="未同步的项目会话"
                  icon={<FolderKanban size={15} aria-hidden="true" />}
                  expandable
                  expanded={hasQuery || unresolvedExpanded}
                  expandToggleDisabled={hasQuery}
                  onToggle={() => setSidebar(prev => ({ ...prev, unresolvedExpanded: !(prev.unresolvedExpanded ?? true) }))}
                >
                  {renderSessionGroup(unresolvedSessions, 'unresolved-project', undefined, true)}
                </NavTreeItem>
              ) : null}

              {showMachines && orphanSessions.length > 0 ? renderSessionGroup(orphanSessions, 'orphan') : null}

              {showMachines ? visibleMachineGroups.map(({ machine, previewSessions: machinePreviews, sessions: matches }) => {
                const isOnline = machine.online
                const canStart = isOnline && !machine.revoked && (machine.kind === 'kubernetes_cluster' || machine.harnesses.some((harness) => harness.available))
                const canAddMachinePreview = canCreateOnMachine(machine)
                const machineDropKey = `machine:${machine.id}`
                const statusLabel = isOnline ? '在线' : '离线'
                const compactReplicaTag = machine.kind === 'kubernetes_cluster'
                  ? `${machine.clusterStatus?.readyReplicas ?? 0}/${machine.clusterConfig?.maxReplicas ?? machine.capacity} Pod`
                  : null
                const isFolded = hasQuery ? false : folded.has(machine.id)
                const machineStatusId = `${statusId}-machine-${encodeURIComponent(machine.id)}`
                return (
                  <NavTreeItem
                    key={machine.id}
                    nodeKey={`machine:${machine.id}`}
                    groupLabel={`${machine.name} 的会话`}
                    emphasis="root"
                    label={machine.name}
                    ariaLabel={machine.name}
                    ariaDescribedBy={machineStatusId}
                    icon={
                      <span className={`machine-node-icon ${isOnline ? 'online' : ''}`}>
                        <MachineIcon os={machine.os} kind={machine.kind} size={16} />
                        <i aria-hidden="true" />
                      </span>
                    }
                    selected={(selected?.kind === 'machine' || selected?.kind === 'machines') && selected.machineId === machine.id}
                    onSelect={() => onOpen({ kind: 'machine', machineId: machine.id })}
                    onContextMenu={(event) => openContextMenu(event, `${machine.name} 操作`, machineMenuItems(machine, isFolded))}
                    dropActive={dropTargetKey === machineDropKey}
                    onDragOver={canAddMachinePreview ? (event) => {
                      if (!canAcceptPreviewDrop(event)) return
                      event.preventDefault()
                      event.stopPropagation()
                      event.dataTransfer.dropEffect = 'copy'
                      if (dropTargetKey !== machineDropKey) setDropTargetKey(machineDropKey)
                    } : undefined}
                    onDragLeave={canAddMachinePreview ? (event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTargetKey === machineDropKey) {
                        setDropTargetKey(null)
                      }
                    } : undefined}
                    onDrop={canAddMachinePreview ? (event) => {
                      void handleTargetDrop(event, { scope: 'machine', machine })
                    } : undefined}
                    expandable
                    expanded={!isFolded}
                    expandToggleDisabled={hasQuery}
                    expandLabel={`${!isFolded ? '收起' : '展开'} ${machine.name}`}
                    onToggle={() => toggleGroup('foldedMachines', machine.id)}
                    meta={
                      <>
                        <span className="sr-only" id={machineStatusId}>{statusLabel}</span>
                        {!isOnline ? (
                          <span className="machine-state-tag" aria-hidden="true">{statusLabel}</span>
                        ) : compactReplicaTag ? (
                          <span className="machine-state-tag machine-cluster-tag">{compactReplicaTag}</span>
                        ) : null}
                      </>
                    }
                    actions={
                      !isLegacy && (canStart || canAddMachinePreview) ? (
                        <ActionMenu
                          label={`在 ${machine.name} 新建或引用`}
                          title="新建或引用 Session"
                          showTooltip={false}
                          icon={<Plus size={13} />}
                          items={[
                            {
                              id: 'new-agent',
                              label: '新建 Agent Session',
                              icon: <SquarePen size={13} />,
                              disabled: !canStart,
                              onSelect: () => onOpen({ kind: 'new', machineId: machine.id }),
                            },
                            ...(canAddMachinePreview
                              ? [{
                                  id: 'new-preview',
                                  label: '添加 Preview Session…',
                                  icon: <Layers size={13} />,
                                  onSelect: () => setLauncherTarget({ scope: 'machine', machine }),
                                }]
                              : []),
                          ]}
                        />
                      ) : undefined
                    }
                  >
                    {machinePreviews.length > 0 ? machinePreviews.map((item) => renderPreviewSessionNode(item, `machine-${machine.id}`)) : null}
                    {matches.length > 0 ? renderSessionGroup(matches, 'session', machine) : null}
                  </NavTreeItem>
                )
              }) : null}

              {remote && showMachines ? (
                <RemoteResourceTree remote={remote} selected={selected} open={onOpen} drag={onRemoteDragStart} search={search}
                  foldedDevices={foldedDevices} expandedClusters={expandedClusters}
                  onToggleDevice={id => toggleGroup('foldedDevices', id)}
                  onToggleCluster={id => toggleGroup('expandedClusters', id)} />
              ) : null}

              {showArchivedSection ? (() => {
                const deletableArchived = archivedSessions.filter((session) =>
                  (canControlSession ? canControlSession(session) : true) && !isBusySession(session),
                )
                const archivedGroupMenuItems: ActionMenuItem[] = [
                  ...(!hasQuery
                    ? [{
                        id: 'toggle-archived',
                        label: isArchivedOpen ? '收起已归档' : '展开已归档',
                        icon: isArchivedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />,
                        onSelect: toggleArchived,
                      }]
                    : []),
                  ...(onPurgeArchivedSessions && deletableArchived.length > 0
                    ? [{
                        id: 'purge-archived',
                        label: '清空已归档',
                        icon: <Trash2 size={13} />,
                        danger: true,
                        dividerBefore: !hasQuery,
                        onSelect: () => onPurgeArchivedSessions(deletableArchived),
                      }]
                    : []),
                ]
                return (
                <NavTreeItem
                  nodeKey="archived"
                  emphasis="root"
                  label="已归档"
                  icon={<Archive size={15} aria-hidden="true" />}
                  expandable
                  expanded={isArchivedOpen}
                  expandToggleDisabled={hasQuery}
                  onToggle={toggleArchived}
                  onContextMenu={(event) => openContextMenu(event, '已归档操作', archivedGroupMenuItems)}
                  meta={<span className="nav-tree-count">{visibleArchivedSessions.length}</span>}
                  actions={
                    onPurgeArchivedSessions && deletableArchived.length > 0 ? (
                      <ActionMenu
                        label="已归档操作"
                        showTooltip={false}
                        items={[
                          {
                            id: 'purge-archived',
                            label: '清空已归档',
                            icon: <Trash2 size={13} />,
                            danger: true,
                            onSelect: () => onPurgeArchivedSessions(deletableArchived),
                          },
                        ]}
                      />
                    ) : undefined
                  }
                >
                  {visibleArchivedSessions.map((session) => {
                    const machine = machineMap.get(session.machineId)
                    const descId = `${statusId}-archived-${encodeURIComponent(session.id)}`
                    const menuItems = sessionMenuItems(session)
                    return (
                      <NavTreeItem
                        key={session.id}
                        nodeKey={`archived:${session.id}`}
                        muted
                        label={session.title}
                        ariaLabel={session.title}
                        ariaDescribedBy={descId}
                        icon={<HarnessIcon harness={machine?.harnesses.find((harness) => harness.id === session.harnessId) ?? { id: session.harnessId }} size={14} />}
                        selected={selected?.kind === 'session' && selected.sessionId === session.id}
                        onSelect={() => onOpen({ kind: 'session', sessionId: session.id })}
                        onContextMenu={(event) => openContextMenu(event, `${session.title} 操作`, menuItems)}
                        draggable={Boolean(onSessionDragStart)}
                        onDragStart={(event) => onSessionDragStart?.(event, session)}
                        onDragEnd={onSessionDragEnd}
                        meta={<span className="sr-only" id={descId}>已归档 · 状态：{statusNames[session.status]}</span>}
                        actions={
                          <ActionMenu
                            label={`${session.title} 打开方式`}
                            showTooltip={false}
                            items={menuItems}
                          />
                        }
                      />
                    )
                  })}
                </NavTreeItem>
                )
              })() : null}
            </NavTree>

            {!showProjects && !showMachines && !showArchived ? (
              <p className="rail-hint" role="status">勾选上方图标以展示项目、机器或归档会话。</p>
            ) : noSearchResults ? (
              <p className="rail-hint" role="status">没有匹配的工作区资源</p>
            ) : !hasQuery && showProjects && !visibleProjects.length && !unresolvedSessions.length && !showMachines && !showArchivedSection ? (
              <p className="rail-hint">暂无项目。可新建项目，或打开「展示机器」直接操作设备。</p>
            ) : !visibleMachines.length && (!remoteActive || !remote?.devices.length) && !visibleProjects.length && !unresolvedSessions.length && !hasQuery ? (
              <p className="rail-hint">前往「设备」接入电脑。</p>
            ) : null}
          </>
        )}
      </RailScrollArea>

      {onCollapse ? (
        <footer className="rail-account">
          <Button
            variant="quiet"
            className="icon-button rail-collapse"
            aria-label={collapsed ? '展开工作区导航' : '收起工作区导航'}
            onClick={onCollapse}
          >
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </Button>
        </footer>
      ) : null}

      {onCollapse && !collapsed ? (
        <div
          className={`rail-resizer${resizing ? ' is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="调整工作区导航宽度"
          aria-valuenow={railWidth}
          aria-valuemin={RAIL_MIN_WIDTH}
          aria-valuemax={RAIL_MAX_WIDTH}
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={() => commitRailWidth(RAIL_DEFAULT_WIDTH)}
          onKeyDown={handleResizerKeyDown}
        />
      ) : null}

      {managementTarget && onSetResidentManagement && (
        <ResidentManagementDialog
          key={managementTarget.id}
          session={managementTarget}
          current={allSessionsById.get(managementTarget.id)}
          ownerId={user?.id}
          onSubmit={onSetResidentManagement}
          onClose={() => setManagementTarget(null)}
        />
      )}
      {personalTimersOpen && api && (
        <Modal title="个人定时任务" wide close={() => setPersonalTimersOpen(false)}>
          <div className="dialog-body">
            <ProjectTimers key={scope} api={api} projectId="" sessions={sessions} residentAgents={personalAgents}
              onOpenSession={session => {
                setPersonalTimersOpen(false)
                onOpen({ kind: 'session', sessionId: session.id })
              }}
            />
          </div>
        </Modal>
      )}
      {launcherTarget && api && onCreatePreviewSession && (
        <PreviewSessionLauncherModal
          key={
            launcherTarget.scope === 'project'
              ? `project:${launcherTarget.project.id}`
              : launcherTarget.scope === 'machine'
                ? `machine:${launcherTarget.machine.id}`
                : 'personal'
          }
          api={api}
          target={launcherTarget}
          machines={machines}
          onCreatePreviewSession={onCreatePreviewSession}
          onCreated={(created, placement) => {
            setLauncherTarget(null)
            openPreviewSession(created, placement === 'right' ? 'right' : placement === 'tab' ? 'tab' : undefined)
          }}
          onOpenNewAgent={({ projectId, machineId, cwd }) => {
            onOpen(
              {
                kind: 'new',
                ...(projectId ? { projectId } : {}),
                ...(machineId ? { machineId } : {}),
                ...(cwd ? { cwd } : {}),
              },
              'tab',
            )
          }}
          onClose={() => setLauncherTarget(null)}
        />
      )}
      {editingPreviewSession && onUpdatePreviewSession && (
        <EditPreviewSessionModal
          key={editingPreviewSession.id}
          session={editingPreviewSession}
          onSave={onUpdatePreviewSession}
          onClose={() => setEditingPreviewSession(null)}
        />
      )}
      {deletePreviewTarget && onDeletePreviewSession && (
        <ConfirmDialog
          title={`移除 Preview Session「${deletePreviewTarget.title}」？`}
          variant="danger"
          confirmLabel="确认移除"
          busyLabel="正在移除…"
          busy={deletingPreview}
          error={deletePreviewError}
          onCancel={() => {
            if (!deletingPreview) {
              setDeletePreviewTarget(null)
              setDeletePreviewError('')
            }
          }}
          onConfirm={async () => {
            if (deletingPreview) return
            setDeletingPreview(true)
            setDeletePreviewError('')
            try {
              await onDeletePreviewSession(deletePreviewTarget.id)
              setDeletePreviewTarget(null)
            } catch (caught) {
              setDeletePreviewError(caught instanceof Error ? caught.message : '移除 Preview Session 失败。')
            } finally {
              setDeletingPreview(false)
            }
          }}
        >
          <p>移除后，{deletePreviewTarget.scope === 'project' ? '项目成员将不再在左侧栏看到此项' : '此项将从你的侧栏移除'}。已发送到对话中的文件与标注不会受影响。</p>
        </ConfirmDialog>
      )}
      <ContextMenu
        open={contextMenu !== null}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        label={contextMenu?.label ?? ''}
        items={contextMenu?.items ?? []}
        host={contextMenu?.host}
        onClose={() => setContextMenu(null)}
      />
    </aside>
  )
})
