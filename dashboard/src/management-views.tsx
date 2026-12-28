import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AlertCircle, ArrowUpRight, CheckCircle2, Folder, FolderKanban, History, Monitor, RefreshCw, UserRound } from 'lucide-react'
import type { InspectInput, InspectResult, Machine, NativeSession, NativeSessionDetail, Operation, Project, ProjectDetail, Session } from './types'
import { isDirectoryWithinRoots, roleLabels, routineProbeReason, summarizeDirectoryLabel } from './composer-helpers'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'
import { Button, Modal, Notice, PresenceDot, time, Tooltip } from './ui'
import { HarnessIcon } from './harness-icon'
import { ModelPicker } from './model-picker'
import { harnessLabel } from './harness-label'

function machinePresence(machine?: Pick<Machine, 'online' | 'revoked'>) {
  const online = Boolean(machine?.online && !machine.revoked)
  const revoked = Boolean(machine?.revoked)
  const label = revoked ? '已撤销' : online ? '在线' : '离线'
  return { online, error: revoked, label }
}

type DirectoriesViewProps = {
  machines: Machine[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  initialMachineId?: string
  initialProjectId?: string
  actions?: ReactNode
  showTitle?: boolean
  embedded?: boolean
  onLoadProject: (projectId: string) => void
  onStartChat: (params: { projectId?: string; machineId?: string; cwd?: string }) => void
  onOpenProject: (projectId: string) => void
  onOpenMachines: () => void
}

export function DirectoriesView(props: DirectoriesViewProps) {
  return (
    <EnsureToastProvider>
      <DirectoriesViewInner {...props} />
    </EnsureToastProvider>
  )
}

function DirectoriesViewInner({
  machines,
  projects,
  projectDetails,
  initialMachineId = '',
  initialProjectId = '',
  actions,
  showTitle = true,
  embedded = false,
  onLoadProject,
  onStartChat,
  onOpenProject,
  onOpenMachines,
}: DirectoriesViewProps) {
  const [machineFilter, setMachineFilter] = useState(initialMachineId)
  const [projectFilter, setProjectFilter] = useState(initialProjectId)

  useEffect(() => {
    setMachineFilter(initialMachineId)
  }, [initialMachineId])

  useEffect(() => {
    setProjectFilter(initialProjectId)
  }, [initialProjectId])

  useEffect(() => {
    for (const project of projects) {
      if (!projectFilter || project.id === projectFilter) onLoadProject(project.id)
    }
  }, [projects, projectFilter, onLoadProject])

  const visibleMachines = machineFilter ? machines.filter((m) => m.id === machineFilter) : machines
  const visibleProjects = projectFilter ? projects.filter((p) => p.id === projectFilter) : projects

  const allScope = '__all__'
  const machineOptions: ChoiceOption<string>[] = useMemo(
    () => [
      { value: allScope, label: '全部可访问机器', icon: <Monitor size={13} /> },
      ...machines.map((machine) => {
        const presence = machinePresence(machine)
        return {
          value: machine.id,
          label: machine.name,
          description: presence.online ? undefined : presence.label,
          icon: <PresenceDot online={presence.online} error={presence.error} label={presence.label} />,
        }
      }),
    ],
    [machines],
  )

  const projectOptions: ChoiceOption<string>[] = useMemo(
    () => [
      { value: allScope, label: '全部项目', icon: <FolderKanban size={13} /> },
      ...projects.map((project) => ({
        value: project.id,
        label: project.name,
        description: roleLabels[project.myRole],
        icon: <FolderKanban size={13} />,
      })),
    ],
    [projects],
  )

  const anyProjectLoading = visibleProjects.some((project) => !projectDetails[project.id])
  const projectLocationRows = visibleProjects.flatMap((project) => {
    const detail = projectDetails[project.id]
    const locs = (detail?.locations ?? []).filter((loc) => !machineFilter || loc.machineId === machineFilter)
    return locs.map((loc) => ({ project, loc }))
  })
  const machineRootRows = !projectFilter
    ? visibleMachines.flatMap((machine) => machine.roots.map((root) => ({ machine, root })))
    : []

  return (
    <div className={`management-page${embedded ? ' management-embedded' : ''}`}>
      <div className="management-inner">
        {!embedded ? (
          <div className="management-header">
            <div className="management-heading">
              <h2 className={showTitle ? undefined : 'sr-only'}>工作目录</h2>
              <p>查看机器根目录与项目授权目录，并可直接发起对话。</p>
            </div>
            <div className="management-header-actions">
              <SelectControl
                compact
                label="按机器筛选"
                value={machineFilter || allScope}
                options={machineOptions}
                onChange={(next) => setMachineFilter(next === allScope ? '' : next)}
              />
              {projects.length ? (
                <SelectControl
                  compact
                  label="按项目筛选"
                  value={projectFilter || allScope}
                  options={projectOptions}
                  onChange={(next) => setProjectFilter(next === allScope ? '' : next)}
                />
              ) : null}
              {actions ? <div className="overview-inline-actions">{actions}</div> : null}
            </div>
          </div>
        ) : null}

        {!machines.length && projectLocationRows.length === 0 ? (
          anyProjectLoading ? (
            <p className="muted-note" role="status">正在加载目录配置…</p>
          ) : (
            <div className="empty-panel">
              <p>当前账号下还没有可用执行机器。</p>
              <Button variant="primary" onClick={onOpenMachines}>前往机器概览</Button>
            </div>
          )
        ) : null}

        {visibleProjects.length && (machines.length > 0 || projectLocationRows.length > 0) ? (
          <section className="management-section" aria-label="项目绑定目录">
            <div className="management-section-head">
              <h3>项目绑定目录</h3>
            </div>
            {projectLocationRows.length ? (
              <div className="flat-list">
                {projectLocationRows.map(({ project, loc }) => {
                  const machine = machines.find((item) => item.id === loc.machineId)
                  const presence = machinePresence(machine)
                  return (
                    <div className="flat-row" key={loc.id}>
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <FolderKanban size={14} aria-hidden="true" />
                          <strong>{project.name}</strong>
                          {loc.name ? <span className="muted-tag">{loc.name}</span> : null}
                          <PresenceDot online={presence.online} error={presence.error} label={presence.label} />
                          {!embedded ? <span className="muted-tag">{machine?.name ?? loc.machineId}</span> : null}
                        </div>
                        <span className="mono flat-row-sub">{loc.cwd}</span>
                      </div>
                      <div className="flat-row-actions">
                        <Button size="sm" variant="quiet" onClick={() => onOpenProject(project.id)}>项目设置</Button>
                        {project.myRole !== 'viewer' ? (
                          <Button
                            size="sm"
                            disabled={!presence.online}
                            onClick={() => onStartChat({ projectId: project.id, machineId: loc.machineId, cwd: loc.cwd })}
                          >
                            新建对话
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : anyProjectLoading ? (
              <p className="muted-note" role="status">正在加载项目绑定目录…</p>
            ) : (
              <p className="muted-note">当前筛选下没有已绑定的项目目录。</p>
            )}
          </section>
        ) : null}

        {!projectFilter && visibleMachines.length ? (
          <section className="management-section" aria-label="机器允许目录">
            <div className="management-section-head">
              <h3>机器配置的根目录</h3>
            </div>
            {machineRootRows.length ? (
              <div className="flat-list">
                {machineRootRows.map(({ machine, root }) => {
                  const presence = machinePresence(machine)
                  return (
                    <div className="flat-row" key={`${machine.id}::${root}`}>
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <PresenceDot online={presence.online} error={presence.error} label={presence.label} />
                          <strong>{embedded ? summarizeDirectoryLabel(root) : machine.name}</strong>
                          {!embedded ? <span className="muted-tag">{machine.os} / {machine.arch}</span> : null}
                        </div>
                        <span className="mono flat-row-sub"><Folder size={12} aria-hidden="true" /> {root}</span>
                      </div>
                      <div className="flat-row-actions">
                        <Button
                          size="sm"
                          disabled={!presence.online || !machine.harnesses.some((h) => h.available)}
                          onClick={() => onStartChat({ machineId: machine.id, cwd: root })}
                        >
                          新建对话
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="muted-note">当前机器未配置可用根目录。</p>
            )}
          </section>
        ) : null}
      </div>
    </div>
  )
}

type HarnessesViewProps = {
  machines: Machine[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  sessions?: Session[]
  currentUserId?: string
  initialMachineId?: string
  initialHarnessId?: string
  initialProjectId?: string
  initialCwd?: string
  initialModelId?: string
  actions?: ReactNode
  showTitle?: boolean
  embedded?: boolean
  lockProject?: boolean
  hideContextControls?: boolean
  active?: boolean
  onContextChange?: (context: { harnessId?: string; cwd?: string; modelId?: string }) => void
  onLoadProject: (projectId: string) => void
  onInspect: (machineId: string, harnessId: string, input: InspectInput, signal?: AbortSignal, onCreated?: (operation: Operation) => void) => Promise<InspectResult>
  onCancelInspect?: (id: string) => Promise<boolean>
  onStartChat: (params: { projectId?: string; machineId?: string; harnessId?: string; cwd?: string; resumeSessionId?: string; resumeTitle?: string }) => void
}

export function HarnessesView(props: HarnessesViewProps) {
  return (
    <EnsureToastProvider>
      <HarnessesViewInner {...props} />
    </EnsureToastProvider>
  )
}

function HarnessesViewInner({
  machines,
  projects,
  projectDetails,
  sessions = [],
  currentUserId,
  initialMachineId = '',
  initialHarnessId = '',
  initialProjectId = '',
  initialCwd = '',
  initialModelId = '',
  actions,
  showTitle = true,
  embedded = false,
  lockProject = false,
  hideContextControls = false,
  active = true,
  onContextChange,
  onLoadProject,
  onInspect,
  onCancelInspect,
  onStartChat,
}: HarnessesViewProps) {
  const toast = useToast()
  const [machineId, setMachineId] = useState(initialMachineId)
  const [projectId, setProjectId] = useState(initialProjectId)
  const [harnessId, setHarnessId] = useState(initialHarnessId)
  const [expanded, setExpanded] = useState(true)
  const detailsId = useId()
  const [cwd, setCwd] = useState(initialCwd)
  const [catalog, setCatalog] = useState<InspectResult | null>(null)
  const [sessionsPage, setSessionsPage] = useState<{ items: NativeSession[]; nextCursor?: string; result?: InspectResult } | null>(null)
  const [selectedNativeId, setSelectedNativeId] = useState<string | null>(null)
  const [nativeDetail, setNativeDetail] = useState<NativeSessionDetail | null>(null)
  const [loadingCatalog, setLoadingCatalog] = useState(false)
  const [loadingSessions, setLoadingSessions] = useState(false)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [catalogInspectError, setCatalogInspectError] = useState<string | null>(null)
  const [historyInspectError, setHistoryInspectError] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [reloadCatalogKey, setReloadCatalogKey] = useState(0)
  const [reloadHistoryKey, setReloadHistoryKey] = useState(0)
  const [refreshModelId, setRefreshModelId] = useState(initialModelId)
  const [refreshOperationId, setRefreshOperationId] = useState<string | null>(null)
  const [catalogMessage, setCatalogMessage] = useState<string | null>(null)

  const settledRef = useRef({ scope: '', reloadCatalog: 0, reloadHistory: 0, catalog: false, sessions: false })
  const previewSettledRef = useRef(false)
  const refreshRequestRef = useRef<{ scope: string; revision: number; modelId: string } | null>(null)
  const forceOperationRef = useRef<{ id: string; generation: number } | null>(null)
  const [pendingShareResume, setPendingShareResume] = useState<{ id: string; title: string; cwd: string } | null>(null)
  const scopeGenRef = useRef(0)
  const catalogGenRef = useRef(0)
  const historyGenRef = useRef(0)
  const catalogAbortRef = useRef<AbortController | null>(null)
  const sessionsAbortRef = useRef<AbortController | null>(null)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const detailAbortRef = useRef<AbortController | null>(null)
  const detailSeqRef = useRef(0)
  const reloadCatalogKeyRef = useRef(reloadCatalogKey)
  reloadCatalogKeyRef.current = reloadCatalogKey
  const reloadHistoryKeyRef = useRef(reloadHistoryKey)
  reloadHistoryKeyRef.current = reloadHistoryKey

  useEffect(() => { setMachineId(initialMachineId) }, [initialMachineId])
  useEffect(() => { setHarnessId(initialHarnessId); setExpanded(true) }, [initialHarnessId])
  useEffect(() => { setProjectId(initialProjectId) }, [initialProjectId])
  useEffect(() => { setCwd(initialCwd) }, [initialCwd])
  useEffect(() => { if (projectId) onLoadProject(projectId) }, [projectId, onLoadProject])

  const effectiveMachineId = useMemo(() => {
    if (machineId && machines.some((item) => item.id === machineId)) return machineId
    return machines.find((item) => item.online && !item.revoked)?.id ?? machines[0]?.id ?? ''
  }, [machineId, machines])

  const selectedMachine = machines.find((item) => item.id === effectiveMachineId)
  const activeProject = projectId ? projects.find((item) => item.id === projectId) : undefined
  const activeDetail = projectId ? projectDetails[projectId] : undefined
  const isViewer = Boolean(projectId && (!activeProject || activeProject.myRole === 'viewer'))
  const isMachineOwner = !currentUserId || !selectedMachine?.ownerId || selectedMachine.ownerId === currentUserId

  const availableDirs = useMemo(() => {
    if (!selectedMachine) return []
    if (projectId) {
      return (activeDetail?.locations ?? [])
        .filter((loc) => loc.machineId === selectedMachine.id)
        .map((loc) => loc.cwd)
    }
    return initialCwd && isMachineOwner && isDirectoryWithinRoots(initialCwd, selectedMachine.roots, selectedMachine.os) && !selectedMachine.roots.includes(initialCwd)
      ? [initialCwd, ...selectedMachine.roots]
      : selectedMachine.roots
  }, [selectedMachine, projectId, activeDetail, initialCwd, isMachineOwner])

  const effectiveCwd = useMemo(() => {
    if (cwd) return cwd
    return availableDirs[0] ?? ''
  }, [cwd, availableDirs])

  const effectiveHarnessId = useMemo(() => {
    if (!selectedMachine) return ''
    if (harnessId) return harnessId
    return selectedMachine.harnesses.find((item) => item.available)?.id ?? selectedMachine.harnesses[0]?.id ?? ''
  }, [selectedMachine, harnessId])

  const selectedHarness = selectedMachine?.harnesses.find((item) => item.id === effectiveHarnessId)
  const selectedHarnessLabel = selectedHarness ? harnessLabel(selectedHarness, selectedMachine?.harnesses ?? []) : ''
  const cwdAllowed = Boolean(selectedMachine && effectiveCwd && (projectId ? availableDirs.includes(effectiveCwd) : isDirectoryWithinRoots(effectiveCwd, selectedMachine.roots, selectedMachine.os)))
  const targetMachineId = selectedMachine?.id ?? ''
  const targetInstanceId = selectedMachine?.instanceId ?? ''
  const machineOnline = Boolean(selectedMachine && selectedMachine.online && !selectedMachine.revoked)
  const targetHarnessId = selectedHarness?.id ?? ''
  const targetHarnessAvailable = Boolean(selectedHarness?.available)
  const targetHarnessCanInspect = Boolean(selectedHarness?.capabilities.inspect)
  const canInspect = Boolean(
    targetMachineId &&
    machineOnline &&
    targetHarnessId &&
    targetHarnessAvailable &&
    targetHarnessCanInspect &&
    cwdAllowed &&
    (isMachineOwner || Boolean(activeProject)) &&
    effectiveCwd,
  )
  const canInspectHistory = canInspect && (Boolean(projectId) || isMachineOwner)
  const scopeKey = `${currentUserId ?? ''}::${targetMachineId}::${targetInstanceId}::${machineOnline}::${targetHarnessId}::${targetHarnessAvailable}::${targetHarnessCanInspect}::${effectiveCwd}::${projectId}::${canInspectHistory}`

  useEffect(() => {
    setRefreshModelId(initialModelId)
  }, [scopeKey, initialModelId])

  useEffect(() => {
    scopeGenRef.current += 1
    catalogAbortRef.current?.abort()
    catalogAbortRef.current = null
    sessionsAbortRef.current?.abort()
    sessionsAbortRef.current = null
    loadMoreAbortRef.current?.abort()
    loadMoreAbortRef.current = null
    detailAbortRef.current?.abort()
    detailAbortRef.current = null
    detailSeqRef.current += 1

    settledRef.current = {
      scope: scopeKey,
      reloadCatalog: reloadCatalogKeyRef.current,
      reloadHistory: reloadHistoryKeyRef.current,
      catalog: false,
      sessions: false,
    }
    previewSettledRef.current = false
    setCatalog(null)
    setSessionsPage(null)
    setSelectedNativeId(null)
    setNativeDetail(null)
    setCatalogInspectError(null)
    setHistoryInspectError(null)
    setDetailError(null)
    setCatalogMessage(null)
    setPendingShareResume(null)
    setRefreshOperationId(null)
    setLoadingCatalog(false)
    setLoadingSessions(false)
    setLoadingDetail(false)

    return () => {
      scopeGenRef.current += 1
      loadMoreAbortRef.current?.abort()
      loadMoreAbortRef.current = null
      detailAbortRef.current?.abort()
      detailAbortRef.current = null
      detailSeqRef.current += 1
    }
  }, [scopeKey])

  useEffect(() => {
    catalogGenRef.current += 1
    const currentCatalogGen = catalogGenRef.current
    const currentScopeGen = scopeGenRef.current
    catalogAbortRef.current?.abort()
    const attempt = settledRef.current
    const explicitReload = attempt.reloadCatalog !== reloadCatalogKey
    if (explicitReload) {
      attempt.reloadCatalog = reloadCatalogKey
      setCatalogInspectError(null)
      setCatalogMessage(null)
    }
    setRefreshOperationId(null)
    setLoadingCatalog(false)
    if (!active) {
      refreshRequestRef.current = null
    }
    if (!active || !canInspect || !targetMachineId || !targetHarnessId) {
      catalogAbortRef.current = null
      return () => {
        catalogGenRef.current += 1
      }
    }
    if (!explicitReload && attempt.catalog) {
      catalogAbortRef.current = null
      return () => {
        catalogGenRef.current += 1
      }
    }

    const controller = new AbortController()
    catalogAbortRef.current = controller
    const isCurrent = () =>
      scopeGenRef.current === currentScopeGen &&
      catalogGenRef.current === currentCatalogGen &&
      !controller.signal.aborted &&
      settledRef.current === attempt
    const baseInput = { cwd: effectiveCwd, ...(projectId ? { projectId } : {}) }
    const refreshRequest = refreshRequestRef.current
    const forceRefresh = refreshRequest?.scope === scopeKey && refreshRequest.revision === reloadCatalogKey
    setLoadingCatalog(true)
    setCatalogInspectError(null)
    void onInspect(
      targetMachineId,
      targetHarnessId,
      {
        kind: 'catalog',
        ...baseInput,
        ...(forceRefresh ? { forceRefresh: true, ...(refreshRequest.modelId ? { modelId: refreshRequest.modelId } : {}) } : {}),
      },
      controller.signal,
      (operation) => {
        if (isCurrent() && forceRefresh && operation.status === 'pending') {
          forceOperationRef.current = { id: operation.id, generation: currentCatalogGen }
          setRefreshOperationId(operation.id)
        }
      },
    )
      .then((res) => {
        if (isCurrent()) {
          attempt.catalog = true
          setCatalog(res)
          setRefreshOperationId(null)
        }
      })
      .catch((caught) => {
        if (isCurrent()) {
          attempt.catalog = true
          setCatalogInspectError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (catalogGenRef.current === currentCatalogGen && scopeGenRef.current === currentScopeGen) {
          setLoadingCatalog(false)
          setRefreshOperationId(null)
          forceOperationRef.current = null
        }
      })

    return () => {
      catalogGenRef.current += 1
      controller.abort()
      const pending = forceOperationRef.current
      if (pending?.generation === currentCatalogGen && onCancelInspect) {
        forceOperationRef.current = null
        void onCancelInspect(pending.id).catch(() => console.warn('旧模型目录请求未确认取消，设备将按任务期限清理。'))
      }
      if (catalogAbortRef.current === controller) catalogAbortRef.current = null
    }
  }, [active, scopeKey, canInspect, targetMachineId, targetHarnessId, effectiveCwd, projectId, onInspect, onCancelInspect, reloadCatalogKey])

  useEffect(() => {
    historyGenRef.current += 1
    const currentHistoryGen = historyGenRef.current
    const currentScopeGen = scopeGenRef.current
    sessionsAbortRef.current?.abort()
    const attempt = settledRef.current
    const explicitReload = attempt.reloadHistory !== reloadHistoryKey
    if (explicitReload) {
      attempt.reloadHistory = reloadHistoryKey
      previewSettledRef.current = false
      setSelectedNativeId(null)
      setNativeDetail(null)
      setDetailError(null)
      setHistoryInspectError(null)
      loadMoreAbortRef.current?.abort()
      loadMoreAbortRef.current = null
      detailAbortRef.current?.abort()
      detailAbortRef.current = null
      detailSeqRef.current += 1
      setLoadingDetail(false)
    }
    setLoadingSessions(false)
    if (!active) {
      loadMoreAbortRef.current?.abort()
      loadMoreAbortRef.current = null
      detailAbortRef.current?.abort()
      detailAbortRef.current = null
      detailSeqRef.current += 1
      setLoadingDetail(false)
      if (!previewSettledRef.current) {
        setSelectedNativeId(null)
        setNativeDetail(null)
        setDetailError(null)
      }
    }
    if (!active || !canInspectHistory || !targetMachineId || !targetHarnessId) {
      sessionsAbortRef.current = null
      return () => {
        historyGenRef.current += 1
      }
    }
    if (!explicitReload && attempt.sessions) {
      sessionsAbortRef.current = null
      return () => {
        historyGenRef.current += 1
      }
    }

    const controller = new AbortController()
    sessionsAbortRef.current = controller
    const isCurrent = () =>
      scopeGenRef.current === currentScopeGen &&
      historyGenRef.current === currentHistoryGen &&
      !controller.signal.aborted &&
      settledRef.current === attempt
    const baseInput = { cwd: effectiveCwd, ...(projectId ? { projectId } : {}) }
    setLoadingSessions(true)
    setHistoryInspectError(null)
    void onInspect(targetMachineId, targetHarnessId, { kind: 'native_sessions', ...baseInput, limit: 30 }, controller.signal)
      .then((res) => {
        if (isCurrent()) {
          attempt.sessions = true
          setSessionsPage({ items: res.nativeSessions ?? [], nextCursor: res.nextCursor, result: res })
        }
      })
      .catch((caught) => {
        if (isCurrent()) {
          attempt.sessions = true
          setHistoryInspectError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (historyGenRef.current === currentHistoryGen && scopeGenRef.current === currentScopeGen) {
          setLoadingSessions(false)
        }
      })

    return () => {
      historyGenRef.current += 1
      controller.abort()
      if (sessionsAbortRef.current === controller) sessionsAbortRef.current = null
    }
  }, [active, scopeKey, canInspectHistory, targetMachineId, targetHarnessId, effectiveCwd, projectId, onInspect, reloadHistoryKey])

  async function loadMoreSessions() {
    const requestCursor = sessionsPage?.nextCursor
    if (!active || !canInspect || !targetMachineId || !targetHarnessId || !requestCursor || loadingSessions) return
    const requestGen = scopeGenRef.current
    const requestHistoryGen = historyGenRef.current
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    loadMoreAbortRef.current = controller
    setLoadingSessions(true)
    setHistoryInspectError(null)
    try {
      const res = await onInspect(
        targetMachineId,
        targetHarnessId,
        {
          kind: 'native_sessions',
          cwd: effectiveCwd,
          cursor: requestCursor,
          limit: 30,
          ...(projectId ? { projectId } : {}),
        },
        controller.signal,
      )
      if (scopeGenRef.current !== requestGen || historyGenRef.current !== requestHistoryGen || controller.signal.aborted) return
      setSessionsPage((current) => {
        if (!current || current.nextCursor !== requestCursor) return current
        const existingIds = new Set(current.items.map((item) => item.id))
        const appended = (res.nativeSessions ?? []).filter((item) => !existingIds.has(item.id))
        return {
          items: [...current.items, ...appended],
          nextCursor: res.nextCursor,
          result: res,
        }
      })
    } catch (caught) {
      if (scopeGenRef.current === requestGen && historyGenRef.current === requestHistoryGen && !controller.signal.aborted) {
        setHistoryInspectError(errorMessage(caught))
      }
    } finally {
      if (loadMoreAbortRef.current === controller) loadMoreAbortRef.current = null
      if (scopeGenRef.current === requestGen && historyGenRef.current === requestHistoryGen) setLoadingSessions(false)
    }
  }

  async function previewNativeSession(nativeSession: Pick<NativeSession, 'id' | 'cwd'>) {
    if (!active || !canInspect || !targetMachineId || !targetHarnessId) return
    const requestGen = scopeGenRef.current
    const requestHistoryGen = historyGenRef.current
    detailAbortRef.current?.abort()
    const controller = new AbortController()
    detailAbortRef.current = controller
    detailSeqRef.current += 1
    const requestSeq = detailSeqRef.current
    previewSettledRef.current = false
    setSelectedNativeId(nativeSession.id)
    setNativeDetail(null)
    setDetailError(null)
    setLoadingDetail(true)
    try {
      const res = await onInspect(
        targetMachineId,
        targetHarnessId,
        {
          kind: 'native_session',
          cwd: effectiveCwd,
          nativeSessionId: nativeSession.id,
          ...(projectId ? { projectId } : {}),
        },
        controller.signal,
      )
      if (
        scopeGenRef.current !== requestGen ||
        historyGenRef.current !== requestHistoryGen ||
        detailSeqRef.current !== requestSeq ||
        controller.signal.aborted
      ) {
        return
      }
      previewSettledRef.current = true
      setNativeDetail(res.nativeSession ?? null)
    } catch (caught) {
      if (
        scopeGenRef.current === requestGen &&
        historyGenRef.current === requestHistoryGen &&
        detailSeqRef.current === requestSeq &&
        !controller.signal.aborted
      ) {
        previewSettledRef.current = true
        setDetailError(errorMessage(caught))
      }
    } finally {
      if (detailAbortRef.current === controller) detailAbortRef.current = null
      if (scopeGenRef.current === requestGen && historyGenRef.current === requestHistoryGen && detailSeqRef.current === requestSeq) {
        setLoadingDetail(false)
      }
    }
  }

  const machineOptions: ChoiceOption<string>[] = useMemo(
    () =>
      machines.map((item) => {
        const presence = machinePresence(item)
        return {
          value: item.id,
          label: item.name,
          description: presence.online ? undefined : presence.label,
          icon: <PresenceDot online={presence.online} error={presence.error} label={presence.label} />,
        }
      }),
    [machines],
  )

  const visibleMachineHarnesses = useMemo(
    () => (selectedMachine?.harnesses ?? []).filter((item) => item.available || item.id === harnessId),
    [harnessId, selectedMachine],
  )

  const harnessOptions: ChoiceOption<string>[] = useMemo(
    () =>
      visibleMachineHarnesses.map((item) => ({
        value: item.id,
        label: harnessLabel(item, selectedMachine?.harnesses ?? []),
        description: !item.available ? (item.reason ?? '不可用') : item.protocol,
        icon: <HarnessIcon harness={item} />,
      })),
    [selectedMachine, visibleMachineHarnesses],
  )

  const dirOptions: ChoiceOption<string>[] = useMemo(
    () =>
      availableDirs.map((item) => ({
        value: item,
        label: summarizeDirectoryLabel(item),
        description: item,
        icon: <Folder size={13} />,
      })),
    [availableDirs],
  )

  const personalScope = '__personal__'
  const projectOptions: ChoiceOption<string>[] = useMemo(
    () => [
      { value: personalScope, label: '个人范围', icon: <UserRound size={13} /> },
      ...projects.map((p) => ({ value: p.id, label: p.name, icon: <FolderKanban size={13} /> })),
    ],
    [projects],
  )

  function triggerContinue(item: { id: string; title?: string; cwd: string }) {
    if (!active || isViewer || !selectedMachine || !selectedHarness) return
    const labelTitle = item.title || item.id
    const alreadyShared = Boolean(projectId && sessions.some((session) => session.projectId === projectId && session.nativeSessionId === item.id))
    if (activeProject && isMachineOwner && !alreadyShared) {
      setPendingShareResume({ id: item.id, title: labelTitle, cwd: item.cwd })
      return
    }
    onStartChat({
      machineId: selectedMachine.id,
      harnessId: selectedHarness.id,
      cwd: item.cwd,
      projectId: projectId || undefined,
      resumeSessionId: item.id,
      resumeTitle: labelTitle,
    })
  }

  const continueLabel = activeProject ? `在项目「${activeProject.name}」中继续` : '继续此对话'

  const supportsNativeList = Boolean(sessionsPage?.result?.capabilities.nativeSessions ?? catalog?.capabilities.nativeSessions)
  const supportsNativePreview = Boolean(sessionsPage?.result?.capabilities.nativeHistory ?? catalog?.capabilities.nativeHistory)
  const allWarnings = [...(catalog?.warnings ?? []), ...(sessionsPage?.result?.warnings ?? [])]
  const canWarmCatalog = Boolean(
    canInspect &&
    onCancelInspect &&
    currentUserId &&
    selectedMachine?.ownerId === currentUserId &&
    selectedMachine.sessionConfig === true &&
    (!projectId || activeProject?.myRole === 'owner' || activeProject?.myRole === 'editor'),
  )

  async function cancelRefresh() {
    if (!refreshOperationId || !onCancelInspect) return
    try {
      const cancelled = await onCancelInspect(refreshOperationId)
      if (cancelled) {
        catalogAbortRef.current?.abort()
        forceOperationRef.current = null
        setRefreshOperationId(null)
        setLoadingCatalog(false)
        setCatalogMessage('已取消刷新请求。')
        toast.info('已取消刷新请求')
      } else {
        setCatalogMessage('请求已结束，正在接收最终状态。')
      }
    } catch (caught) {
      const msg = `取消请求未确认：${errorMessage(caught)}`
      setCatalogMessage(msg)
      toast.error(msg)
    }
  }

  const catalogState = catalog?.catalog?.state
  const catalogError = catalog?.catalog?.error?.trim() || ''
  const showCatalogCapabilities = Boolean(
    canInspect &&
    catalog &&
    catalogState !== 'unloaded' &&
    (
      (catalog.capabilities.models && catalog.models?.length) ||
      ((catalog.capabilities.skills || catalog.capabilities.commands) && catalog.tokens?.length) ||
      !catalog.capabilities.models
    ),
  )

  const harnessDetails = selectedHarness ? (
    <section className="harness-details" id={detailsId} aria-label="公开能力与原生会话">
      {canInspect ? (
        <div className="catalog-refresh-controls">
          {catalog?.models?.length ? (
            <ModelPicker
              models={catalog.models}
              value={refreshModelId}
              onChange={(next) => {
                setRefreshModelId(next)
                onContextChange?.({ modelId: next })
              }}
              harnessKey={catalog.harnessKey}
              disabled={!active || loadingCatalog}
            />
          ) : null}
          <Button
            size="sm"
            disabled={!active || !canWarmCatalog || loadingCatalog}
            onClick={() => {
              refreshRequestRef.current = { scope: scopeKey, revision: reloadCatalogKey + 1, modelId: refreshModelId }
              setReloadCatalogKey((value) => value + 1)
            }}
          >
            <RefreshCw size={14} />{loadingCatalog ? '读取中…' : '刷新模型与设置'}
          </Button>
          {refreshOperationId && onCancelInspect ? (
            <Button variant="quiet" size="sm" onClick={() => void cancelRefresh()}>取消读取</Button>
          ) : null}
          {catalog?.catalog?.fetchedAt ? <span className="muted-note">读取于 {time(catalog.catalog.fetchedAt)}</span> : null}
          {!canWarmCatalog ? <span className="muted-note">需要设备所有者与支持目录刷新的 Node。</span> : null}
        </div>
      ) : null}
      {catalogMessage ? <p className="muted-note" role="status">{catalogMessage}</p> : null}
      {!loadingCatalog && catalogError ? (
        <Notice tone="error">
          {catalogState === 'stale' ? `目录刷新失败，保留上次结果：${catalogError}` : `目录读取失败：${catalogError}`}
        </Notice>
      ) : null}
      {!loadingCatalog && catalogState === 'unloaded' && !catalogError ? (
        <p className="muted-note">
          {canWarmCatalog ? '尚未读取原生模型目录。点击「刷新模型与设置」后获取。' : '尚未读取原生模型目录。'}
        </p>
      ) : null}

      {!machineOnline ? (
        <Notice>目标机器当前{selectedMachine?.revoked ? '已撤销' : '离线'}，无法向 Node 发起实时查询。</Notice>
      ) : !selectedHarness.available ? (
        <Notice>{selectedHarnessLabel} 当前不可用：{selectedHarness.reason ?? '请先在目标机器安装并完成 Harness 自身登录。'}</Notice>
      ) : !selectedHarness.capabilities.inspect ? (
        <Notice>该机器上的 Node 或适配器不支持远程目录与原生历史查询。</Notice>
      ) : !cwdAllowed ? (
        <Notice>{projectId ? '当前项目在这台机器上还没有绑定工作目录。' : '当前机器未配置可用根目录。'}</Notice>
      ) : null}

      {!loadingCatalog && catalogInspectError ? (
        <Notice tone="error">
          {catalogInspectError}
          <button type="button" disabled={!active} onClick={() => setReloadCatalogKey((n) => n + 1)}>重试查询</button>
        </Notice>
      ) : null}

      {allWarnings.length ? (
        <div className="warnings-stack">
          {allWarnings.map((warning, idx) => (
            <div className="inline-warning" key={`${warning}-${idx}`}>
              <AlertCircle size={14} aria-hidden="true" />
              <span>{warning}</span>
            </div>
          ))}
        </div>
      ) : null}

      {showCatalogCapabilities && catalog ? (
        <div className="inspect-catalog-grid">
          <div className="inspect-block">
            <h4>模型能力</h4>
            {catalog.capabilities.models && catalog.models?.length ? (
              <p className="muted-note">已加载 {catalog.models.length} 个原生模型，可在上方模型选择器中切换。</p>
            ) : (
              <p className="muted-note">
                {selectedHarness.protocol === 'acp'
                  ? 'ACP 适配器通常在建立具体会话后才会协商模型列表。'
                  : '该 Harness 当前未返回可枚举模型列表。'}
              </p>
            )}
          </div>

          {(catalog.capabilities.skills || catalog.capabilities.commands) && catalog.tokens?.length ? (
            <div className="inspect-block">
              <h4>原生输入语法（Skills / 命令）</h4>
              <div className="chip-wrap">
                {catalog.tokens.map((token) => {
                  const chip = <span className="meta-chip mono" key={token.id}>{token.insertText}</span>
                  return token.description ? <Tooltip key={token.id} content={token.description}>{chip}</Tooltip> : chip
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {canInspect ? (
        <div className="native-history-area">
          <div className="native-history-heading">
            <h4>原生会话记录</h4>
            <Button
              variant="quiet"
              size="sm"
              disabled={!active || !canInspectHistory || loadingSessions}
              onClick={() => setReloadHistoryKey((value) => value + 1)}
            >
              <RefreshCw size={14} />刷新历史
            </Button>
          </div>
          {!loadingSessions && historyInspectError ? (
            <Notice tone="error">
              {historyInspectError}
              <button type="button" disabled={!active} onClick={() => setReloadHistoryKey((n) => n + 1)}>重试历史</button>
            </Notice>
          ) : null}
          {!projectId && !isMachineOwner ? (
            <Notice>该机器通过项目共享授权；请选择对应项目范围查看已共享的原生会话记录。</Notice>
          ) : null}
          {projectId && !isMachineOwner ? (
            <p className="muted-note">仅显示已共享到此项目的原生会话记录。</p>
          ) : null}
          {canInspectHistory && loadingSessions && !sessionsPage ? (
            <p className="muted-note" role="status">正在查询原生会话目录…</p>
          ) : canInspectHistory && sessionsPage && !supportsNativeList ? (
            <div className="unsupported-note">
              <History size={15} aria-hidden="true" />
              <span>
                {selectedHarnessLabel}（{selectedHarness.protocol}）未通过公开协议提供原生会话列表枚举。若已有原生会话 ID，可在新建对话时恢复。
              </span>
            </div>
          ) : canInspectHistory && sessionsPage?.items.length ? (
            <div className="native-history-split">
              <div className="flat-list">
                {sessionsPage.items.map((item) => (
                  <div className={`flat-row${selectedNativeId === item.id ? ' flat-row-selected' : ''}`} key={item.id}>
                    <div className="flat-row-main">
                      <div className="flat-row-title">
                        <strong>{item.title || item.id}</strong>
                        {item.updatedAt ? <span className="muted-tag">{time(item.updatedAt)}</span> : null}
                      </div>
                      <span className="mono flat-row-sub">{item.cwd}</span>
                    </div>
                    <div className="flat-row-actions">
                      {supportsNativePreview ? (
                        <Button variant="quiet" size="sm" onClick={() => void previewNativeSession(item)}>预览</Button>
                      ) : null}
                      <Button
                        size="sm"
                        disabled={!active || isViewer || !selectedHarness.capabilities.resume}
                        title={isViewer ? '只读成员不可发起或恢复项目会话' : undefined}
                        onClick={() => triggerContinue(item)}
                      >
                        {continueLabel}
                        <ArrowUpRight size={13} />
                      </Button>
                    </div>
                  </div>
                ))}
                {sessionsPage.nextCursor ? (
                  <div className="load-more-row">
                    <Button variant="quiet" size="sm" disabled={!active || loadingSessions} onClick={() => void loadMoreSessions()}>
                      {loadingSessions ? '正在加载…' : '加载更多记录'}
                    </Button>
                  </div>
                ) : null}
              </div>

              {selectedNativeId ? (
                <div className="native-preview-pane">
                  <div className="native-preview-head">
                    <strong>{nativeDetail?.title ?? selectedNativeId}</strong>
                    {nativeDetail ? (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={!active || isViewer || !selectedHarness.capabilities.resume}
                        title={isViewer ? '只读成员不可发起或恢复项目会话' : undefined}
                        onClick={() => triggerContinue(nativeDetail)}
                      >
                        <CheckCircle2 size={13} />{continueLabel}
                      </Button>
                    ) : null}
                  </div>
                  {detailError ? (
                    <Notice tone="error">
                      {detailError}
                      <button
                        type="button"
                        onClick={() => {
                          if (!selectedNativeId) return
                          const target = sessionsPage?.items.find((item) => item.id === selectedNativeId) ?? {
                            id: selectedNativeId,
                            cwd: effectiveCwd,
                          }
                          void previewNativeSession(target)
                        }}
                      >
                        重试预览
                      </button>
                    </Notice>
                  ) : loadingDetail ? (
                    <p className="muted-note" role="status">正在读取原生消息记录…</p>
                  ) : nativeDetail?.messages.length ? (
                    <div className="native-preview-messages">
                      {nativeDetail.messages.map((msg, idx) => (
                        <div className={`native-preview-msg role-${msg.role}`} key={`${msg.role}-${idx}`}>
                          <strong>{msg.role === 'user' ? '用户' : selectedHarnessLabel}</strong>
                          <p>{msg.text}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted-note">暂无可预览的公开消息文本。</p>
                  )}
                </div>
              ) : null}
            </div>
          ) : canInspectHistory && sessionsPage ? (
            <p className="muted-note">当前目录范围下没有找到可恢复的原生会话。</p>
          ) : null}
        </div>
      ) : null}
    </section>
  ) : null

  const directoryPicker = availableDirs.length ? (
    <span className="picker-host">
      <SelectControl
        compact
        label="工作目录"
        triggerTitle={effectiveCwd || undefined}
        value={effectiveCwd}
        options={dirOptions}
        onChange={(next) => {
          setCwd(next)
          onContextChange?.({ cwd: next })
        }}
      />
    </span>
  ) : null

  return (
    <div className={`management-page${embedded ? ' management-embedded' : ''}`}>
      <div className="management-inner">
        {!embedded ? (
          <div className="management-header">
            <div className="management-heading">
              <h2 className={showTitle ? undefined : 'sr-only'}>Harness 列表</h2>
              <p>查看机器可用的适配器、模型能力与原生会话历史。</p>
            </div>
            <div className="management-header-actions">
              {actions ? <div className="overview-inline-actions">{actions}</div> : null}
            </div>
          </div>
        ) : null}

        {!hideContextControls ? (
          <div className="filter-bar">
            {!embedded ? (
              <SelectControl
                compact
                label="执行机器"
                value={effectiveMachineId}
                options={machineOptions}
                disabled={!machines.length}
                placeholder="选择机器"
                onChange={(next) => {
                  setMachineId(next)
                  setCwd('')
                }}
              />
            ) : null}
            {projects.length && !lockProject ? (
              <SelectControl
                compact
                label="项目范围"
                value={projectId || personalScope}
                options={projectOptions}
                onChange={(next) => {
                  setProjectId(next === personalScope ? '' : next)
                  setCwd('')
                }}
              />
            ) : null}
            {directoryPicker}
            <SelectControl
              compact
              label="Harness"
              value={effectiveHarnessId}
              options={harnessOptions}
              disabled={!harnessOptions.length}
              placeholder="选择 Harness"
              onChange={(next) => {
                setHarnessId(next)
                onContextChange?.({ harnessId: next, modelId: undefined })
              }}
            />
          </div>
        ) : null}

        {harnessId && !selectedHarness ? <Notice>所选 Harness 已不可用，请重新选择。</Notice> : null}

        {selectedMachine ? (
          <section className="management-section" aria-label="机器上报的 Harness">
            <div className="management-section-head">
              <h3>{embedded ? '已安装的 Harness' : `${selectedMachine.name} · 适配器状态`}</h3>
            </div>
            <div className="flat-list">
              {visibleMachineHarnesses.length === 0 ? (
                <p className="muted-note" style={{ padding: '12px 14px' }}>当前设备暂未检测到已安装的 Harness，可在「机器管理」中查看或配置可执行路径。</p>
              ) : null}
              {visibleMachineHarnesses.map((item) => {
                const isSelected = item.id === effectiveHarnessId
                const pluginLabel = item.pluginVersion ? `设备插件 · ${item.pluginVersion}` : undefined
                const showReason = item.reason && (!item.available || !routineProbeReason.test(item.reason))
                return (
                  <div className={`harness-accordion-item${isSelected ? ' harness-accordion-selected' : ''}`} key={item.id}>
                    <div className="flat-row">
                      <Button
                        variant="quiet"
                        className="harness-row-toggle"
                        disabled={!active}
                        aria-label={`${harnessLabel(item, selectedMachine.harnesses)} 能力与历史`}
                        aria-description={pluginLabel}
                        title={item.protocol}
                        aria-expanded={isSelected && expanded}
                        aria-controls={isSelected ? detailsId : undefined}
                        onClick={() => {
                          if (isSelected) setExpanded((value) => !value)
                          else {
                            setExpanded(true)
                            setHarnessId(item.id)
                            onContextChange?.({ harnessId: item.id, modelId: undefined })
                          }
                        }}
                      >
                        <span className="flat-row-title">
                          <HarnessIcon harness={item} />
                          <strong>{harnessLabel(item, selectedMachine.harnesses)}</strong>
                          {pluginLabel ? <span className="muted-tag" style={{ overflowWrap: 'anywhere' }}>{pluginLabel}</span> : null}
                          {!item.available ? <span className="muted-tag">不可用</span> : null}
                        </span>
                        {showReason && !(isSelected && expanded) ? <span className="flat-row-sub">{item.reason}</span> : null}
                      </Button>
                      <div className="flat-row-actions">
                        {item.available && !isViewer ? (
                          <Button
                            size="sm"
                            disabled={!active || !machineOnline || !effectiveCwd}
                            onClick={() =>
                              onStartChat({
                                machineId: selectedMachine.id,
                                harnessId: item.id,
                                projectId: projectId || undefined,
                                cwd: effectiveCwd || undefined,
                              })
                            }
                          >
                            新建对话
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {isSelected ? <div hidden={!expanded}>{harnessDetails}</div> : null}
                  </div>
                )
              })}
            </div>
          </section>
        ) : null}
      </div>

      {active && pendingShareResume && activeProject && selectedMachine && selectedHarness ? (
        <Modal title="共享原生历史到项目" close={() => setPendingShareResume(null)}>
          <div className="dialog-body">
            <p>
              将在项目「{activeProject.name}」中继续「{pendingShareResume.title}」，历史将对项目成员可见。
            </p>
            <p className="field-hint">确认后，该原生会话记录将关联到此项目。</p>
            <div className="dialog-actions">
              <Button variant="quiet" onClick={() => setPendingShareResume(null)}>取消</Button>
              <Button
                variant="primary"
                onClick={() => {
                  const target = pendingShareResume
                  setPendingShareResume(null)
                  onStartChat({
                    machineId: selectedMachine.id,
                    harnessId: selectedHarness.id,
                    cwd: target.cwd,
                    projectId: activeProject.id,
                    resumeSessionId: target.id,
                    resumeTitle: target.title,
                  })
                }}
              >
                在项目「{activeProject.name}」中继续
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
