import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PlatformApi } from './api'
import type { CloudSkillSummary } from './cloud-skill-contract'
import { ArrowUpRight, Boxes, FolderKanban, MessageSquarePlus, Monitor, Plus, Terminal, UserRound, X } from 'lucide-react'
import type {
  ComposerAttachmentItem,
  CreateWorkspaceInput,
  Machine,
  MessageAttachment,
  MessageInput,
  OpenSession,
  Project,
  ProjectDetail,
  Session,
  StartConversationInput,
  Workspace,
  WorkspaceProbeResponse,
} from './types'
import { buildCloudSkillTokens, canCreateProjectSession, canManageProject, defaultManagedProjectRoot, deriveSessionTitle, isDirectoryWithinRoots, mergeComposerTokens, sameDirectoryPath, selectCapableMachine, summarizeDirectoryLabel } from './composer-helpers'
import type { ComposerReferenceOption } from './composer-helpers'
import { isPersonalWorkspace } from './workspace-contract'
import { catalogAutoRefreshSignal, describeCatalogStatus, hasModelSettingsFailure, isClusterOwner, isModelSettingsUnloaded } from './catalog-status'
import type { CatalogCacheEntry, EnsureCatalogFn } from './catalog-status'
import { Composer } from './composer'
import { SessionMcpPicker } from './session-mcp-picker'
import { harnessLabel } from './harness-label'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { isCapacityBlockingSession } from './session-state'
import { Button, Notice, PresenceDot } from './ui'
import { HarnessIcon } from './harness-icon'
import { clusterReplicaSummary, MachineIcon } from './machine-icon'
import { WorkspacePicker } from './workspace-picker'
import type { WorkspacePickerItem } from './workspace-picker'
import { CreateMainWorkspaceModal, DeriveBranchWorkspaceModal } from './workspace-modals'

export const QUICK_START_PROMPTS = [
  {
    id: 'code-review',
    label: '代码审查',
    prompt: '检查最近的代码改动，指出潜在 bug、边界条件遗漏与改进建议',
  },
  {
    id: 'check-project',
    label: '梳理项目结构',
    prompt: '梳理当前项目的目录结构、核心模块职责与近期改动',
  },
  {
    id: 'explain-code',
    label: '解释一段代码',
    prompt: '阅读并解释核心模块的职责、数据流与关键边界条件：',
  },
  {
    id: 'debug-tests',
    label: '排查报错信息',
    prompt: '分析失败测试或报错日志，定位根因并给出最小修复方案',
  },
] as const

export type NewConversationSnapshot = {
  projectId: string
  machineId: string
  harnessId: string
  workspaceId?: string
  cwd: string
  modelId: string
  modelReviewed: boolean
  worktree?: boolean
  autoApprove?: boolean
  nativeChoices?: { scope: string; values: Record<string, string> }
  attachments?: ComposerAttachmentItem[]
  resolvedMachineId?: string
  resolvedWorkspaceId?: string
  resolvedCwd?: string
}
export type NewConversationDraftSnapshot = NewConversationSnapshot

type Props = {
  machines: Machine[]
  sessions: Session[]
  projects: Project[]
  workspaces?: readonly Workspace[]
  workspacesLoading?: boolean
  cloudSkills?: readonly CloudSkillSummary[]
  projectDetails: Record<string, ProjectDetail>
  currentUserId?: string
  mcpApi?: Pick<PlatformApi, 'configurations'>
  draft: string
  onDraftChange: (next: string) => void
  snapshot?: NewConversationSnapshot
  onSnapshotChange?: (next: NewConversationSnapshot) => void
  externalSubmitting?: boolean
  externalError?: string | null
  initialProjectId?: string
  initialMachineId?: string
  initialHarnessId?: string
  initialWorkspaceId?: string
  autoFocus?: boolean
  initialCwd?: string
  initialModelId?: string
  requireModelReview?: boolean
  resumeSessionId?: string
  resumeTitle?: string
  onClearResume?: () => void
  onLoadProject: (projectId: string) => void
  onLoadWorkspaces?: (params: { projectId?: string; machineId?: string }) => Promise<void> | void
  onEnsurePersonalWorkspace?: (machineId: string) => Promise<Workspace | null>
  onCreateWorkspace?: (input: CreateWorkspaceInput) => Promise<Workspace>
  onProbeMachine?: (machineId: string, cwd?: string, signal?: AbortSignal) => Promise<WorkspaceProbeResponse>
  inspectCache: Record<string, CatalogCacheEntry>
  onEnsureCatalog: EnsureCatalogFn
  onStart: (input: StartConversationInput, message: MessageInput, localAttachments?: ComposerAttachmentItem[]) => Promise<boolean>
  onResumeOnly?: (input: OpenSession) => Promise<boolean>
  onCreateProject: () => void
  onOpenMachines: () => void
  onOpenProject: (projectId: string) => void
  onOpenHarnesses: (params?: { machineId?: string; harnessId?: string; projectId?: string; cwd?: string; modelId?: string }) => void
  referenceOptions?: readonly ComposerReferenceOption[]
  onLoadReferences?: () => void
  onSearchWorkspaceFiles?: (query: string) => void
  onUploadAsset?: (file: File, projectId?: string) => Promise<MessageAttachment>
  onRevokePreviewUrl?: (url: string) => void
  injectedReference?: { nonce: number; option: ComposerReferenceOption } | null
  leadingAction?: ReactNode
  renderCaseBoard?: (project: Project) => ReactNode
  workspaceActions?: ReactNode
  showTitle?: boolean
}

export function NewConversationPage({
  machines,
  sessions,
  projects,
  workspaces = [],
  workspacesLoading = false,
  cloudSkills,
  projectDetails,
  currentUserId,
  mcpApi,
  draft,
  onDraftChange,
  snapshot,
  onSnapshotChange,
  externalSubmitting = false,
  externalError,
  initialProjectId = '',
  initialMachineId = '',
  initialHarnessId = '',
  initialWorkspaceId = '',
  autoFocus = true,
  initialCwd = '',
  initialModelId = '',
  requireModelReview = false,
  resumeSessionId,
  resumeTitle,
  onClearResume,
  onLoadProject,
  onLoadWorkspaces,
  onEnsurePersonalWorkspace,
  onCreateWorkspace,
  onProbeMachine,
  inspectCache,
  onEnsureCatalog,
  onStart,
  onResumeOnly,
  onCreateProject,
  onOpenMachines,
  onOpenProject,
  onOpenHarnesses,
  referenceOptions,
  onLoadReferences,
  onSearchWorkspaceFiles,
  onUploadAsset,
  onRevokePreviewUrl,
  injectedReference,
  leadingAction,
  workspaceActions,
  renderCaseBoard,
  showTitle = true,
}: Props) {
  const visibleProjects = useMemo(
    () => projects.filter((item) => !item.isPersonal && item.id !== 'personal'),
    [projects],
  )
  const [projectId, setProjectId] = useState(() => snapshot?.projectId ?? initialProjectId)
  const [machineId, setMachineId] = useState(() => snapshot?.machineId ?? initialMachineId)
  const [harnessId, setHarnessId] = useState(() => snapshot?.harnessId ?? initialHarnessId)
  const [workspaceId, setWorkspaceId] = useState(() => snapshot?.workspaceId ?? initialWorkspaceId)
  // Restoring several panes must focus just one. Subsequent focus changes
  // may come from clicking a control, which must retain keyboard focus.
  const [focusOnMount] = useState(autoFocus)
  const [cwd, setCwd] = useState(() => snapshot?.cwd ?? initialCwd)
  const [modelId, setModelId] = useState(() => snapshot?.modelId ?? initialModelId)
  const [modelReviewed, setModelReviewed] = useState(() => snapshot?.modelReviewed ?? !requireModelReview)
  const [workspaceModal, setWorkspaceModal] = useState<'derive' | 'create-main' | null>(null)
  const [ensuredPersonalWorkspace, setEnsuredPersonalWorkspace] = useState<Record<string, Workspace>>({})
  const [loadedWorkspaceProject, setLoadedWorkspaceProject] = useState('')
  const ensuredPersonalAttemptedRef = useRef<Set<string>>(new Set())
  const [autoApprove, setAutoApprove] = useState(() => {
    if (snapshot?.autoApprove !== undefined) return Boolean(snapshot.autoApprove)
    const initialProj = initialProjectId
      ? (projectDetails[initialProjectId]?.project ?? visibleProjects.find((item) => item.id === initialProjectId))
      : undefined
    return Boolean(initialProj?.defaultAutoApprove)
  })
  const autoApproveTouchedRef = useRef(snapshot?.autoApprove !== undefined)
  const [nativeChoices, setNativeChoices] = useState<{ scope: string; values: Record<string, string> } | undefined>(() => snapshot?.nativeChoices)
  const [attachments, setAttachments] = useState<ComposerAttachmentItem[]>(() => snapshot?.attachments ?? [])
  const [composerConfiguration, setComposerConfiguration] = useState<{ values: Record<string, string>; valid: boolean }>({ values: {}, valid: true })
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitLock = useRef(false)
  const mountedRef = useRef(true)
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null)
  const isSubmitting = submitting || externalSubmitting

  const onSnapshotChangeRef = useRef(onSnapshotChange)
  onSnapshotChangeRef.current = onSnapshotChange
  const hasSnapshotRef = useRef(Boolean(snapshot))
  hasSnapshotRef.current = Boolean(snapshot)
  const onLoadWorkspacesRef = useRef(onLoadWorkspaces)
  onLoadWorkspacesRef.current = onLoadWorkspaces
  const onEnsurePersonalWorkspaceRef = useRef(onEnsurePersonalWorkspace)
  onEnsurePersonalWorkspaceRef.current = onEnsurePersonalWorkspace

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!hasSnapshotRef.current) setProjectId(initialProjectId)
  }, [initialProjectId])

  useEffect(() => {
    if (!hasSnapshotRef.current && initialMachineId) setMachineId(initialMachineId)
  }, [initialMachineId])

  useEffect(() => {
    if (!hasSnapshotRef.current && initialHarnessId) setHarnessId(initialHarnessId)
  }, [initialHarnessId])

  useEffect(() => {
    if (!hasSnapshotRef.current && initialWorkspaceId) setWorkspaceId(initialWorkspaceId)
  }, [initialWorkspaceId])

  useEffect(() => {
    if (!hasSnapshotRef.current && initialCwd) setCwd(initialCwd)
  }, [initialCwd])

  useEffect(() => {
    if (!hasSnapshotRef.current) setModelId(initialModelId)
  }, [initialModelId])

  useEffect(() => {
    if (projectId) onLoadProject(projectId)
  }, [projectId, onLoadProject])

  const activeProject = visibleProjects.find((item) => item.id === projectId)
  const activeProjectDetail = projectId ? projectDetails[projectId] : undefined
  const projectDefaultAutoApprove = Boolean(
    projectId && (activeProjectDetail?.project.defaultAutoApprove ?? activeProject?.defaultAutoApprove),
  )

  useEffect(() => {
    if (!autoApproveTouchedRef.current) {
      setAutoApprove(projectDefaultAutoApprove)
    }
  }, [projectId, projectDefaultAutoApprove])
  const activeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const session of sessions) {
      if (isCapacityBlockingSession(session)) {
        counts.set(session.machineId, (counts.get(session.machineId) ?? 0) + 1)
      }
    }
    return counts
  }, [sessions])

  const scopedMachines = useMemo(() => {
    const isOwnedMachine = (machine: Machine) => !currentUserId || !machine.ownerId || machine.ownerId === currentUserId
    if (!projectId) {
      return machines.filter(isOwnedMachine)
    }
    const allowedIds = new Set((activeProjectDetail?.locations ?? []).map((loc) => loc.machineId))
    for (const ws of workspaces) {
      if (!ws.isPersonal && ws.projectId === projectId && ws.status !== 'deleting') allowedIds.add(ws.machineId)
    }
    const canUseOwnedMachines = Boolean(activeProject && canManageProject(activeProject.myRole))
    return machines.filter((machine) => allowedIds.has(machine.id) || (canUseOwnedMachines && isOwnedMachine(machine)))
  }, [projectId, machines, currentUserId, activeProjectDetail, activeProject, workspaces])

  const preferredMachineId = projectId
    ? (activeProjectDetail?.project.defaultMachineId || activeProject?.defaultMachineId || undefined)
    : undefined
  const preferredHarnessId = harnessId || (projectId
    ? (activeProjectDetail?.project.defaultHarnessId || activeProject?.defaultHarnessId || undefined)
    : undefined)

  const machineSelection = useMemo(() => {
    if (machineId) {
      return {
        machine: scopedMachines.find((item) => item.id === machineId),
        routedCrossMachine: false,
        tier: 1 as const,
      }
    }
    const preferredSelection = selectCapableMachine({
      machines: scopedMachines,
      activeCounts,
      preferredMachineId,
      harnessId: preferredHarnessId,
    })
    if (preferredSelection.machine) return preferredSelection
    // If project's defaultHarnessId isn't available anywhere, still prefer any capable online machine
    // over an agent-less relay node or offline machine when user hasn't explicitly locked a harness.
    if (!harnessId && preferredHarnessId) {
      const anyCapable = selectCapableMachine({
        machines: scopedMachines,
        activeCounts,
        preferredMachineId,
      })
      if (anyCapable.machine) return anyCapable
    }
    return {
      machine: scopedMachines[0],
      routedCrossMachine: false,
      tier: 3 as const,
    }
  }, [machineId, scopedMachines, activeCounts, preferredMachineId, preferredHarnessId, harnessId])

  const effectiveMachineId = machineId || machineSelection.machine?.id || ''

  const selectedMachine = scopedMachines.find((item) => item.id === effectiveMachineId)
  const machineOnline = Boolean(selectedMachine && selectedMachine.online && !selectedMachine.revoked)

  const mergedWorkspaces = useMemo(() => {
    const byId = new Map<string, Workspace>()
    for (const ws of workspaces) byId.set(ws.id, ws)
    for (const ws of Object.values(ensuredPersonalWorkspace)) {
      if (!byId.has(ws.id)) byId.set(ws.id, ws)
    }
    return [...byId.values()]
  }, [workspaces, ensuredPersonalWorkspace])

  const scopedWorkspaces = useMemo(() => {
    if (!selectedMachine) return []
    return mergedWorkspaces
      .filter((ws) => {
        if (ws.machineId !== selectedMachine.id || ws.status === 'deleting') return false
        if (!projectId) return isPersonalWorkspace(ws)
        return ws.projectId === projectId && !ws.isPersonal
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'main' ? -1 : 1
        if (a.kind === 'main' && Boolean(a.isDefault) !== Boolean(b.isDefault)) {
          return a.isDefault ? -1 : 1
        }
        if (a.kind === 'branch') return b.updatedAt.localeCompare(a.updatedAt)
        return a.name.localeCompare(b.name)
      })
  }, [mergedWorkspaces, selectedMachine, projectId])

  // A shared machine can be reachable solely through a project workspace.
  // Discover those machines before choosing an unbound checkout directory.
  const personalMachineId = projectId ? '' : effectiveMachineId
  useEffect(() => {
    const load = onLoadWorkspacesRef.current
    if (!load) return
    if (!projectId) {
      if (personalMachineId) void load({ projectId: 'personal', machineId: personalMachineId })
      return
    }
    let active = true
    void Promise.resolve(load({ projectId })).then(() => {
      if (active) setLoadedWorkspaceProject(projectId)
    })
    return () => { active = false }
  }, [projectId, personalMachineId])
  const discoveringWorkspaces = Boolean(projectId && onLoadWorkspaces && loadedWorkspaceProject !== projectId)

  const hasPersonalDefaultOnMachine = useMemo(
    () => scopedWorkspaces.some((ws) => isPersonalWorkspace(ws) && ws.kind === 'main' && ws.isDefault),
    [scopedWorkspaces],
  )

  useEffect(() => {
    if (projectId || !selectedMachine || !machineOnline || hasPersonalDefaultOnMachine) return
    const ensureFn = onEnsurePersonalWorkspaceRef.current
    if (!ensureFn) return
    const attemptKey = selectedMachine.id
    if (ensuredPersonalAttemptedRef.current.has(attemptKey)) return
    ensuredPersonalAttemptedRef.current.add(attemptKey)
    let cancelled = false
    void ensureFn(selectedMachine.id)
      .then((ws) => {
        if (cancelled || !mountedRef.current || !ws) return
        setEnsuredPersonalWorkspace((current) => ({ ...current, [selectedMachine.id]: ws }))
      })
      .catch(() => {
        // Keep machine root fallback usable if personal workspace ensure fails transiently.
      })
    return () => {
      cancelled = true
    }
  }, [projectId, selectedMachine, machineOnline, hasPersonalDefaultOnMachine])

  const directoryChoices = useMemo(() => {
    if (!selectedMachine) return []
    if (!projectId) {
      const roots = initialCwd && selectedMachine.id === initialMachineId && isDirectoryWithinRoots(initialCwd, selectedMachine.roots, selectedMachine.os) && !selectedMachine.roots.includes(initialCwd)
        ? [initialCwd, ...selectedMachine.roots]
        : selectedMachine.roots
      return roots.map((root) => ({
        value: root,
        label: summarizeDirectoryLabel(root),
        description: root,
      }))
    }
    const boundChoices = (activeProjectDetail?.locations ?? [])
      .filter((loc) => loc.machineId === selectedMachine.id)
      .map((loc) => ({
        value: loc.cwd,
        label: loc.mode === 'managed' ? (loc.name?.trim() || '默认工作目录（自动检出）') : summarizeDirectoryLabel(loc.cwd, loc.name),
        description: loc.cwd,
      }))
    if (boundChoices.length > 0 || scopedWorkspaces.length > 0 || discoveringWorkspaces) return boundChoices
    const isOwned = !currentUserId || !selectedMachine.ownerId || selectedMachine.ownerId === currentUserId
    // A project still loading may already have a binding on this machine.
    const autoRoot = activeProjectDetail && isOwned ? defaultManagedProjectRoot(selectedMachine, projectId) : ''
    if (autoRoot) {
      return [{
        value: autoRoot,
        label: '默认工作目录（自动检出）',
        description: autoRoot,
      }]
    }
    return []
  }, [selectedMachine, projectId, activeProjectDetail, initialCwd, initialMachineId, currentUserId, scopedWorkspaces, discoveringWorkspaces])

  const workspacePickerItems: WorkspacePickerItem[] = useMemo(() => {
    if (!selectedMachine) return []
    const items: WorkspacePickerItem[] = scopedWorkspaces.map((ws) => ({
      key: ws.id,
      workspaceId: ws.id,
      name: ws.name,
      kind: ws.kind,
      path: ws.path,
      branchName: ws.branchName,
      originLabel: ws.parentWorkspaceName || (ws.originPath ? summarizeDirectoryLabel(ws.originPath) : undefined),
      isDefault: ws.isDefault,
      disabled: ws.status !== 'ready',
      workspace: ws,
    }))
    for (const choice of directoryChoices) {
      const alreadyListed = items.some((item) => sameDirectoryPath(item.path, choice.value, selectedMachine.os))
      if (!alreadyListed) {
        items.push({
          key: `path:${choice.value}`,
          name: choice.label,
          kind: 'main',
          path: choice.value,
        })
      }
    }
    return items
  }, [selectedMachine, scopedWorkspaces, directoryChoices])

  const selectedWorkspaceItem = useMemo(() => {
    if (!selectedMachine) return undefined
    if (workspaceId) {
      return workspacePickerItems.find((item) => item.workspaceId === workspaceId)
    }
    if (cwd) {
      return workspacePickerItems.find((item) => sameDirectoryPath(item.path, cwd, selectedMachine.os))
    }
    return workspacePickerItems.find((item) => item.kind === 'main' && item.isDefault && !item.disabled)
      ?? workspacePickerItems.find((item) => item.kind === 'main' && !item.disabled)
      ?? workspacePickerItems.find((item) => !item.disabled)
      ?? workspacePickerItems[0]
  }, [selectedMachine, workspaceId, cwd, workspacePickerItems])

  const effectiveWorkspaceId = selectedWorkspaceItem?.workspaceId ?? ''
  const effectiveCwd = useMemo(() => {
    if (workspaceId && selectedWorkspaceItem) return selectedWorkspaceItem.path
    if (cwd) return cwd
    return selectedWorkspaceItem?.path ?? directoryChoices[0]?.value ?? ''
  }, [workspaceId, selectedWorkspaceItem, cwd, directoryChoices])

  useEffect(() => {
    onSnapshotChangeRef.current?.({
      projectId,
      machineId,
      harnessId,
      ...(workspaceId ? { workspaceId } : {}),
      cwd,
      modelId,
      modelReviewed,
      ...(autoApproveTouchedRef.current ? { autoApprove } : autoApprove ? { autoApprove: true } : {}),
      nativeChoices,
      ...(attachments.length ? { attachments } : {}),
      ...(effectiveMachineId ? { resolvedMachineId: effectiveMachineId } : {}),
      ...(effectiveWorkspaceId ? { resolvedWorkspaceId: effectiveWorkspaceId } : {}),
      ...(effectiveCwd ? { resolvedCwd: effectiveCwd } : {}),
    })
  }, [projectId, machineId, harnessId, workspaceId, cwd, modelId, modelReviewed, autoApprove, nativeChoices, attachments, effectiveMachineId, effectiveWorkspaceId, effectiveCwd])

  const effectiveHarnessId = useMemo(() => {
    if (!selectedMachine) return ''
    if (harnessId) return harnessId
    const projectDefaultHarness = projectId
      ? (activeProjectDetail?.project.defaultHarnessId || activeProject?.defaultHarnessId)
      : undefined
    if (projectDefaultHarness && selectedMachine.harnesses.some((item) => item.id === projectDefaultHarness && item.available)) {
      return projectDefaultHarness
    }
    return selectedMachine.harnesses.find((item) => item.available)?.id ?? ''
  }, [selectedMachine, harnessId, projectId, activeProjectDetail, activeProject])

  const selectedHarness = selectedMachine?.harnesses.find((item) => item.id === effectiveHarnessId)
  const selectedHarnessLabel = selectedHarness ? harnessLabel(selectedHarness, selectedMachine?.harnesses ?? []) : ''
  const cwdAllowed = Boolean(
    selectedMachine && (
      (effectiveWorkspaceId && selectedWorkspaceItem && !selectedWorkspaceItem.disabled) ||
      (!effectiveWorkspaceId && !workspaceId && effectiveCwd && (projectId
        ? directoryChoices.some((item) => item.value === effectiveCwd)
        : isDirectoryWithinRoots(effectiveCwd, selectedMachine.roots, selectedMachine.os)))
    ),
  )
  const machineActiveCount = selectedMachine ? activeCounts.get(selectedMachine.id) ?? 0 : 0
  const effectiveMachineCapacity = selectedMachine
    ? (selectedMachine.kind === 'kubernetes_cluster'
        ? Math.max(selectedMachine.capacity, selectedMachine.clusterConfig?.maxReplicas ?? 0)
        : selectedMachine.capacity)
    : 0
  const atCapacity = Boolean(selectedMachine && machineActiveCount >= effectiveMachineCapacity)
  const clusterStandby = Boolean(
    selectedMachine &&
    selectedMachine.kind === 'kubernetes_cluster' &&
    machineOnline &&
    (selectedMachine.clusterStatus?.readyReplicas ?? 0) === 0,
  )

  const catalogKey = selectedMachine && selectedHarness && effectiveCwd
    ? `${selectedMachine.id}::${selectedHarness.id}::${effectiveCwd}::${projectId}`
    : null
  const selectedMachineId = selectedMachine?.id ?? ''
  const selectedHarnessId = selectedHarness?.id ?? ''
  const canInspectCatalog = Boolean(
    catalogKey && selectedMachineId && machineOnline && selectedHarness?.available && selectedHarness.capabilities.inspect && cwdAllowed,
  )
  const catalogSignal = catalogAutoRefreshSignal(selectedMachine, selectedHarnessId)

  useEffect(() => {
    if (!canInspectCatalog || !selectedMachineId || !selectedHarnessId || !effectiveCwd) return
    onEnsureCatalog({
      machineId: selectedMachineId,
      harnessId: selectedHarnessId,
      cwd: effectiveCwd,
      ...(projectId ? { projectId } : {}),
    })
  }, [canInspectCatalog, selectedMachineId, selectedHarnessId, effectiveCwd, projectId, catalogSignal, onEnsureCatalog])

  const inspectState = (canInspectCatalog && catalogKey ? inspectCache[catalogKey] : undefined) ?? { loading: false }

  const catalog = inspectState.result
  const nativeTokens = catalog?.tokens
  const mergedTokens = useMemo(() => mergeComposerTokens(nativeTokens ?? [], buildCloudSkillTokens(cloudSkills ?? [], projectId || undefined)), [nativeTokens, cloudSkills, projectId])
  const modelUnconfirmed = Boolean(modelId && !(catalog?.capabilities.modelSelection && catalog.models?.some((item) => item.id === modelId)))
  const modelUnavailable = Boolean(!inspectState.loading && modelUnconfirmed)
  const validModelId = modelId
  const viewerBlocked = Boolean(projectId && (!activeProject || !canCreateProjectSession(activeProject.myRole)))
  // Keep personal resource grants out of cloned drafts and discard them on any change of execution context.
  const mcpScope = mcpApi && currentUserId && !resumeSessionId && !viewerBlocked &&
    selectedMachine?.ownerId === currentUserId && selectedMachine.kind !== 'kubernetes_cluster' &&
    selectedMachine.sessionMcp === true && selectedHarness?.available && selectedHarness.protocol === 'acp'
    ? JSON.stringify([currentUserId, projectId, selectedMachine.id, selectedHarness.id, effectiveWorkspaceId, effectiveCwd])
    : null
  const [mcpChoice, setMcpChoice] = useState<{ scope: string; ids: string[]; editing: boolean } | null>(null)
  if (mcpChoice && mcpChoice.scope !== mcpScope) setMcpChoice(null)
  const mcpResourceIds = mcpChoice?.scope === mcpScope ? mcpChoice.ids : []
  const resumeBlocked = Boolean(resumeSessionId && selectedHarness && !selectedHarness.capabilities.resume)
  const ready = Boolean(
    modelReviewed && !viewerBlocked &&
    !modelUnconfirmed &&
    cwdAllowed &&
    selectedMachine &&
    machineOnline &&
    !atCapacity &&
    selectedHarness?.available &&
    selectedHarness.capabilities.prompt &&
    effectiveCwd &&
    !resumeBlocked,
  )

  const personalScopeValue = '__personal__'
  const projectOptions: ChoiceOption<string>[] = useMemo(() => [
    { value: personalScopeValue, label: '个人对话', icon: <UserRound size={13} /> },
    ...visibleProjects.map((project) => ({
      value: project.id,
      label: project.name,
      description: project.myRole === 'viewer' ? '只读权限，不可创建会话' : undefined,
      icon: <FolderKanban size={13} />,
    })),
  ], [visibleProjects])

  const machineOptions: ChoiceOption<string>[] = useMemo(() => scopedMachines.map((machine) => {
    const isOnline = machine.online && !machine.revoked
    const active = activeCounts.get(machine.id) ?? 0
    const cap = machine.kind === 'kubernetes_cluster'
      ? Math.max(machine.capacity, machine.clusterConfig?.maxReplicas ?? 0)
      : machine.capacity
    const full = active >= cap
    const hasHarness = machine.harnesses.some((item) => item.available)
    const replicaSummary = clusterReplicaSummary(machine)
    const reason = machine.revoked
      ? '已撤销访问'
      : !machine.online
        ? '机器离线'
        : full
          ? '已达并发上限'
          : !hasHarness
            ? '暂无可用 Harness'
            : replicaSummary ?? undefined
    return {
      value: machine.id,
      label: machine.name,
      description: reason,
      disabled: !isOnline || !hasHarness,
      icon: (
        <span className="composer-machine-icon">
          <MachineIcon os={machine.os} kind={machine.kind} size={13} />
          <PresenceDot online={isOnline} label={isOnline ? '在线' : '离线'} />
        </span>
      ),
    }
  }), [scopedMachines, activeCounts])

  const harnessOptions: ChoiceOption<string>[] = useMemo(() => (selectedMachine?.harnesses ?? [])
    .filter((item) => item.available)
    .map((item) => ({
      value: item.id,
      label: harnessLabel(item, selectedMachine?.harnesses ?? []),
      icon: <HarnessIcon harness={item} />,
    })), [selectedMachine])

  async function handleSubmit(message: MessageInput): Promise<boolean> {
    if (!ready || isSubmitting || submitLock.current || !selectedMachine || !selectedHarness) return false
    submitLock.current = true
    setSubmitting(true)
    setError(null)
    try {
      const effectiveAutoApprove = Boolean(selectedHarness.capabilities.permissions && autoApprove)
      const attachmentFallback = message.attachments?.length
        ? `附件：${message.attachments[0].name?.trim() || '图片'}`
        : '新对话'
      const startInput: StartConversationInput = {
        machineId: selectedMachine.id,
        harnessId: selectedHarness.id,
        cwd: effectiveCwd,
        title: resumeTitle ? `${resumeTitle} · 继续` : deriveSessionTitle(message.text, attachmentFallback),
        ...(projectId ? { projectId } : {}),
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        ...(message.modelId ? { modelId: message.modelId } : {}),
        ...(message.configOptions ? { configOptions: message.configOptions } : {}),
        ...(mcpResourceIds.length ? { mcpResourceIds } : {}),
        ...(resumeSessionId ? { resumeSessionId } : {}),
        autoApprove: effectiveAutoApprove,
      }
      const nextMessage: MessageInput = effectiveAutoApprove ? { ...message, autoApprove: true } : message
      // The pane snapshot can lag the upload. Keep local preview URLs separate from the API payload.
      const started = attachments.length
        ? await onStart(startInput, nextMessage, attachments)
        : await onStart(startInput, nextMessage)
      if (started && mountedRef.current) setMcpChoice(null)
      return started
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : '启动对话失败，请重试。')
      return false
    } finally {
      submitLock.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  async function handleResumeOnly() {
    if (!ready || !composerConfiguration.valid || !resumeSessionId || !onResumeOnly || isSubmitting || submitLock.current || !selectedMachine || !selectedHarness) return
    submitLock.current = true
    setSubmitting(true)
    setError(null)
    try {
      const effectiveAutoApprove = Boolean(selectedHarness.capabilities.permissions && autoApprove)
      await onResumeOnly({
        machineId: selectedMachine.id,
        harnessId: selectedHarness.id,
        cwd: effectiveCwd,
        title: resumeTitle ? `${resumeTitle} · 继续` : '继续原生对话',
        resumeSessionId,
        ...(projectId ? { projectId } : {}),
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        ...(validModelId ? { modelId: validModelId } : {}),
        ...(Object.keys(composerConfiguration.values).length ? { configOptions: composerConfiguration.values } : {}),
        autoApprove: effectiveAutoApprove,
      })
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : '恢复会话失败，请重试。')
    } finally {
      submitLock.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  let statusWarning: ReactNode = null
  if (projectId && !activeProject) {
    statusWarning = <Notice tone="warning">当前项目不可用，请重新选择对话范围。</Notice>
  } else if (viewerBlocked) {
    statusWarning = <Notice tone="warning">你在「{activeProject?.name}」为只读权限，不可发起或恢复项目会话；可切换为个人对话或其他项目。</Notice>
  } else if (modelUnavailable) {
    statusWarning = <Notice tone="warning">已保留模型「{modelId}」，当前 Harness 尚未确认可使用此模型。<Button variant="quiet" size="sm" onClick={() => setModelId('')}>使用默认模型</Button></Notice>
  } else if (machineId && !selectedMachine) {
    statusWarning = <Notice tone="warning">当前范围无法使用所选机器。请选择对应项目或其他机器。</Notice>
  } else if (harnessId && !selectedHarness) {
    statusWarning = <Notice tone="warning">所选 Harness 已不可用，请重新选择。</Notice>
  } else if (cwd && !cwdAllowed) {
    statusWarning = <Notice tone="warning">所选工作目录已不在当前允许范围内，请重新选择。</Notice>
  } else if (projectId && activeProjectDetail && !directoryChoices.length && !scopedMachines.length) {
    statusWarning = (
      <Notice tone="warning">
        该项目暂无可用执行机器。
        <Button variant="quiet" size="sm" onClick={() => onOpenProject(projectId)}>前往项目查看设置</Button>
      </Notice>
    )
  } else if (!machines.length) {
    statusWarning = (
      <Notice tone="warning">
        还没有接入执行机器。
        <Button variant="quiet" size="sm" onClick={onOpenMachines}>前往设备接入</Button>
      </Notice>
    )
  } else if (selectedMachine && !machineOnline) {
    statusWarning = <Notice tone="warning">所选机器「{selectedMachine.name}」当前{selectedMachine.revoked ? '已撤销' : '离线'}，请选择其他可用机器或等待上线。</Notice>
  } else if (selectedMachine && atCapacity) {
    statusWarning = <Notice tone="warning">机器「{selectedMachine.name}」已达到并发上限，请先结束其他进行中的会话。</Notice>
  } else if (selectedMachine && !selectedHarness) {
    statusWarning = <Notice tone="warning">机器「{selectedMachine.name}」暂无可用 Harness。</Notice>
  } else if (selectedHarness && !selectedHarness.available) {
    statusWarning = <Notice tone="warning">{selectedHarnessLabel} 不可用：{selectedHarness.reason ?? '请检查目标机器上的安装与登录状态。'}</Notice>
  } else if (resumeBlocked) {
    statusWarning = <Notice tone="warning">{selectedHarnessLabel} 暂不支持继续历史对话。</Notice>
  } else if (selectedMachine && !effectiveCwd) {
    statusWarning = <Notice tone="warning">所选机器未配置允许的工作目录。</Notice>
  }

  const canDeriveWorkspace = Boolean(!resumeSessionId && selectedMachine && onCreateWorkspace && !viewerBlocked)
  const canCreateMainWorkspace = Boolean(
    !resumeSessionId &&
    selectedMachine &&
    onCreateWorkspace &&
    !viewerBlocked &&
    (!projectId || canCreateProjectSession(activeProject?.myRole)),
  )
  const isClusterMachine = selectedMachine?.kind === 'kubernetes_cluster'
  const showWorkspacePicker = Boolean(selectedMachine && (workspacePickerItems.length > 0 || canDeriveWorkspace || canCreateMainWorkspace))

  const contextControls = (
    <div className="new-chat-pickers">
      <SelectControl
        compact
        compactTier="secondary"
        showPopoverHeader
        triggerIcon={<UserRound size={13} />}
        label="对话范围"
        value={projectId || personalScopeValue}
        options={projectOptions}
        onChange={(next) => {
          const nextProjectId = next === personalScopeValue ? '' : next
          setProjectId(nextProjectId)
          setMachineId('')
          setHarnessId('')
          setWorkspaceId('')
          setCwd('')
          setModelId('')
          autoApproveTouchedRef.current = false
          setError(null)
        }}
        footerAction={{ label: '新建项目…', onSelect: onCreateProject }}
      />
      <SelectControl
        compact
        compactTier="secondary"
        showPopoverHeader
        triggerIcon={<Monitor size={13} />}
        label="执行机器"
        value={effectiveMachineId}
        options={machineOptions}
        disabled={!scopedMachines.length}
        placeholder="选择机器"
        onChange={(next) => {
          setMachineId(next)
          setHarnessId('')
          setWorkspaceId('')
          setCwd('')
          setModelId('')
          setError(null)
        }}
        footerAction={!projectId ? { label: '管理执行机器…', onSelect: onOpenMachines } : undefined}
      />
      {showWorkspacePicker ? (
        <span className="picker-host">
          <WorkspacePicker
            items={workspacePickerItems}
            selectedKey={selectedWorkspaceItem?.key ?? ''}
            loading={workspacesLoading}
            placeholder="选择工作区"
            onSelect={(item) => {
              setWorkspaceId(item.workspaceId ?? '')
              setCwd(item.path)
              setModelId('')
              setError(null)
            }}
            onDeriveBranch={canDeriveWorkspace ? () => setWorkspaceModal('derive') : undefined}
            deriveDisabled={!machineOnline || scopedWorkspaces.length === 0}
            onCreateMain={canCreateMainWorkspace ? () => setWorkspaceModal('create-main') : undefined}
            createMainLabel={isClusterMachine ? '初始化主工作区…' : '绑定主工作区目录…'}
            createMainDisabled={!machineOnline}
          />
        </span>
      ) : null}
    </div>
  )

  const harnessControl = (
    <SelectControl
      compact
      compactTier="primary"
      align="end"
      className="composer-harness-icon-only"
      showPopoverHeader
      triggerIcon={<Terminal size={13} />}
      label="Harness"
      value={effectiveHarnessId}
      options={harnessOptions}
      disabled={!selectedMachine || !harnessOptions.length}
      placeholder="选择 Harness"
      onChange={(next) => {
        setHarnessId(next)
        setModelId('')
        setError(null)
      }}
      footerAction={selectedMachine ? {
        label: '查看能力与历史记录…',
        onSelect: () => onOpenHarnesses({ machineId: selectedMachine.id, harnessId: effectiveHarnessId || undefined, projectId: projectId || undefined, cwd: effectiveCwd || undefined, modelId: validModelId || undefined }),
      } : undefined}
    />
  )

  const canWarmCluster = canInspectCatalog && isClusterOwner(selectedMachine, currentUserId)
  const catalogStatus = describeCatalogStatus(catalog, inspectState.error, inspectState.loading, { canWarmCluster })
  const effectiveCatalogModelId = validModelId || catalog?.models?.find((item) => item.isDefault)?.id || catalog?.catalog?.modelId || ''
  const composerHandlingModelSettings = Boolean(
    isModelSettingsUnloaded(
      catalog,
      catalog?.models ?? [],
      effectiveCatalogModelId,
      Boolean(selectedMachine?.sessionConfig),
    ) || hasModelSettingsFailure(inspectState.modelStates?.[effectiveCatalogModelId]),
  )
  const handleWarmClusterCatalog = canWarmCluster
    ? () => onEnsureCatalog({
        machineId: selectedMachineId,
        harnessId: selectedHarnessId,
        cwd: effectiveCwd,
        ...(projectId ? { projectId } : {}),
      }, { force: true, warmCluster: true })
    : undefined

  const board = activeProject && !resumeSessionId && renderCaseBoard?.(activeProject)
  const hasPaneHeader = Boolean(workspaceActions || leadingAction)
  const projectDetailsButton = board && activeProject && (
    <Button size="sm" variant="quiet" onClick={() => onOpenProject(activeProject.id)}>项目详情 <ArrowUpRight size={13} /></Button>
  )
  return (
    <div className="new-chat-shell">
      {hasPaneHeader ? (
        <header className="remote-pane-header new-chat-pane-header">
          <div className="remote-pane-title">
            {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
            {board && activeProject ? <><FolderKanban size={16} aria-hidden="true" /><h2>{activeProject.name}</h2></> : <>
              <MessageSquarePlus size={16} aria-hidden="true" />
              <strong>{resumeSessionId ? '继续原生对话' : '新对话'}</strong>
            </>}
          </div>
          <div className="remote-pane-actions">{projectDetailsButton}{workspaceActions ? <div className="remote-inline-actions">{workspaceActions}</div> : null}</div>
        </header>
      ) : null}
      <div className={board ? 'new-chat-page cb-home' : 'new-chat-page'}>
      {board && activeProject && (
        <div className="cb-scroll" key={activeProject.id} role="region" aria-label="项目事项" tabIndex={0}>
          <div className="cb-overview">
            {!hasPaneHeader && <header className="cb-project">
              <h2>{activeProject.name}</h2>
              {projectDetailsButton}
            </header>}
            {board}
          </div>
        </div>
      )}
      <div className="new-chat-center">
        {!board && <header className="new-chat-header">
          <h2 className={showTitle ? undefined : 'sr-only'}>{resumeSessionId ? '继续原生对话' : '开始新对话'}</h2>
          {resumeSessionId ? (
            <div className="resume-banner">
              <span>
                原生会话：<code className="mono">{resumeTitle || resumeSessionId}</code>
                {activeProject && !viewerBlocked ? ` · 在项目「${activeProject.name}」中继续，历史将对项目成员可见` : ''}
              </span>
              {onClearResume ? (
                <Button variant="quiet" size="sm" aria-label="取消恢复原生会话" onClick={onClearResume}>
                  <X size={13} />
                </Button>
              ) : null}
            </div>
          ) : null}
        </header>}

        {statusWarning ? <div className="new-chat-notice">{statusWarning}</div> : null}
        {clusterStandby && !statusWarning ? (
          <div className="new-chat-cluster-hint" role="status">
            <Boxes size={14} aria-hidden="true" />
            <span>当前集群处于 0 副本待命，发送后将自动拉起弹性 Pod 并同步仓库与账号池。</span>
          </div>
        ) : null}
        {!modelReviewed ? <Notice tone="warning">配置状态未确认，请重新选择模型或使用默认配置。<Button variant="quiet" size="sm" onClick={() => { setModelId(''); setModelReviewed(true) }}>使用默认配置</Button></Notice> : null}
        {externalError || error ? <div className="new-chat-notice"><Notice tone="error">{externalError || error}</Notice></div> : null}
        {canInspectCatalog && !composerHandlingModelSettings && (catalogStatus.message || catalogStatus.warnings.length > 0) ? (
          <div
            className={`new-chat-catalog-status${catalogStatus.tone !== 'neutral' ? ` is-${catalogStatus.tone}` : ''}`}
            role="status"
          >
            {catalogStatus.message ? <span>{catalogStatus.message}</span> : null}
            {catalogStatus.warnings.map((warning) => (
              <span key={warning} className="new-chat-catalog-warning">{warning}</span>
            ))}
            {catalogStatus.action === 'warm_cluster' && handleWarmClusterCatalog ? (
              <Button variant="quiet" size="sm" onClick={handleWarmClusterCatalog}>
                {catalogStatus.actionLabel ?? '加载模型'}
              </Button>
            ) : catalogStatus.action === 'refresh' ? (
              <Button
                variant="quiet"
                size="sm"
                onClick={() => onEnsureCatalog({
                  machineId: selectedMachineId,
                  harnessId: selectedHarnessId,
                  cwd: effectiveCwd,
                  ...(projectId ? { projectId } : {}),
                }, true)}
              >
                {catalogStatus.actionLabel ?? '重新读取'}
              </Button>
            ) : null}
          </div>
        ) : null}
        {catalog && !inspectState.loading && !catalog.capabilities.modelSelection && catalog.catalog?.state !== 'unloaded' && !catalogStatus.message && !catalogStatus.warnings.length ? <p className="new-chat-catalog-status">此 Harness 当前未提供模型选择，将使用默认配置。</p> : null}

        <Composer
          label="新对话消息"
          value={draft}
          onChange={onDraftChange}
          onSubmit={handleSubmit}
          placeholder={ready ? '想让 Agent 做什么？' : '请先确认上方环境可用后再发送…'}
          disabled={false}
          canSend={ready && !isSubmitting}
          protocol={selectedHarness?.protocol}
          tokens={mergedTokens}
          referenceOptions={referenceOptions}
          onLoadReferences={onLoadReferences}
          onSearchWorkspaceFiles={onSearchWorkspaceFiles}
          attachmentProjectId={projectId || undefined}
          onUploadAsset={viewerBlocked ? undefined : onUploadAsset}
          attachments={attachments}
          onAttachmentsChange={setAttachments}
          onRevokePreviewUrl={onRevokePreviewUrl}
          injectedReference={injectedReference}
          inspectLoading={inspectState.loading}
          inspectError={inspectState.error ?? null}
          modelStates={inspectState.modelStates}
          models={catalog?.models ?? []}
          catalog={catalog}
          catalogAutoSignal={catalogSignal}
          sessionConfig={selectedMachine?.sessionConfig}
          settingsAction={mcpScope ? {
            label: 'HTTP MCP',
            summary: mcpResourceIds.length ? `已选 ${mcpResourceIds.length} 项` : '选择个人配置',
            disabled: isSubmitting,
            onOpen: () => setMcpChoice({ scope: mcpScope, ids: mcpResourceIds, editing: true }),
          } : undefined}
          contextKey={catalogKey ?? ''}
          showInvalidModelWarning={false}
          persistedNativeChoices={nativeChoices}
          onPersistedNativeChoicesChange={setNativeChoices}
          onConfigurationChange={setComposerConfiguration}
          onEnsureModelSettings={canInspectCatalog ? (targetModelId, options) => onEnsureCatalog({
            machineId: selectedMachineId,
            harnessId: selectedHarnessId,
            cwd: effectiveCwd,
            ...(projectId ? { projectId } : {}),
            modelId: targetModelId,
          }, options) : undefined}
          onRefreshCatalog={canInspectCatalog ? () => onEnsureCatalog({
            machineId: selectedMachineId,
            harnessId: selectedHarnessId,
            cwd: effectiveCwd,
            ...(projectId ? { projectId } : {}),
          }, true) : undefined}
          onWarmClusterCatalog={handleWarmClusterCatalog}
          onRequestModelSettings={modelId => onOpenHarnesses({ machineId: selectedMachineId, harnessId: selectedHarnessId, cwd: effectiveCwd, projectId: projectId || undefined, modelId })}
          canSkipPermissions={Boolean(selectedHarness?.capabilities.permissions)}
          autoApprove={autoApprove}
          onAutoApproveChange={(next) => {
            autoApproveTouchedRef.current = true
            setAutoApprove(next)
          }}
          modelSelection={Boolean(catalog?.capabilities.modelSelection)}
          selectedModelId={validModelId}
          onModelChange={next => { setModelId(next); setModelReviewed(true) }}
          contextControls={contextControls}
          harnessControl={harnessControl}
          trailingAction={resumeSessionId && onResumeOnly ? (
            <Button variant="quiet" size="sm" disabled={!ready || !composerConfiguration.valid || isSubmitting} onClick={() => void handleResumeOnly()}>
              <span>{activeProject ? `在项目「${activeProject.name}」中继续` : '仅恢复连接'}</span>
              <ArrowUpRight size={13} />
            </Button>
          ) : undefined}
          submitLabel="开始对话"
          autoFocus={focusOnMount}
          inputRef={composerInputRef}
        />

        {!board && !resumeSessionId && !draft.trim() && !attachments.length ? (
          <div className="quick-prompts" aria-label="快捷起手提示">
            {QUICK_START_PROMPTS.map((item) => (
              <Button
                key={item.id}
                variant="quiet"
                size="sm"
                className="quick-prompt-chip"
                onClick={() => {
                  onDraftChange(item.prompt)
                  composerInputRef.current?.focus({ preventScroll: true })
                }}
              >
                <Plus size={12} aria-hidden="true" />
                <span>{item.label}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      </div>
      {mcpScope && mcpApi && selectedMachine && mcpChoice?.editing ? (
        <SessionMcpPicker
          api={mcpApi}
          machineName={selectedMachine.name}
          selectedIds={mcpResourceIds}
          close={() => setMcpChoice({ ...mcpChoice, editing: false })}
          onApply={ids => setMcpChoice({ scope: mcpScope, ids, editing: false })}
        />
      ) : null}
      {workspaceModal === 'derive' && selectedMachine && onCreateWorkspace ? (
        <DeriveBranchWorkspaceModal
          sourceWorkspaces={scopedWorkspaces}
          defaultParentWorkspaceId={
            selectedWorkspaceItem?.workspace?.kind === 'main'
              ? selectedWorkspaceItem.workspace.id
              : scopedWorkspaces.find((ws) => ws.kind === 'main')?.id ?? selectedWorkspaceItem?.workspaceId
          }
          projectId={projectId || undefined}
          projectName={activeProject?.name}
          machine={selectedMachine}
          onSubmit={(input) => onCreateWorkspace(input)}
          onCreated={(created) => {
            setWorkspaceId(created.id)
            setCwd(created.path)
            setModelId('')
            setError(null)
          }}
          close={() => setWorkspaceModal(null)}
        />
      ) : null}
      {workspaceModal === 'create-main' && selectedMachine && onCreateWorkspace ? (
        <CreateMainWorkspaceModal
          machine={selectedMachine}
          project={activeProject}
          onProbeMachine={onProbeMachine}
          onSubmit={(input) => onCreateWorkspace(input)}
          onCreated={(created) => {
            setWorkspaceId(created.id)
            setCwd(created.path)
            setModelId('')
            setError(null)
          }}
          close={() => setWorkspaceModal(null)}
        />
      ) : null}
    </div>
  )
}
