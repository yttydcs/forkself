import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { FolderOpen, Sparkles } from 'lucide-react'
import type { PlatformApi } from '@/api'
import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  UIButton,
} from '@/components/ui'
import { FormField } from '@/form-controls'
import type { AutomationInventoryItem, ScopeRef } from '@/kernel-contract'
import { extractMachineAttributes } from '@/kernel-contract'
import { useToast } from '@/toast'
import type { CreateSessionInput, Machine, Project, ProjectDetail, Workspace } from '@/types'
import { Modal, Notice } from '@/ui'
import { errorMessage } from '@/use-platform'

const DEFAULT_MODEL = '__default__'
const PREFERRED_HARNESSES = ['codex', 'antigravity', 'claude'] as const
const DEFAULT_PROMPT = '帮我规划并起草一条新的自动化协议，梳理触发条件、执行节点与验收标准。'
const AUTOMATION_AGENT_GUIDE =
  '请先用 `forkself automation discover` 查看当前可用资源，再起草并通过 `validate`/`dry-run`/`apply` 提交配置草案。'

type DiscoveredModelOption = {
  id: string
  name: string
}

type MachineCandidate = {
  id: string
  name: string
  os?: string
  harnesses: string[]
  roots: string[]
  readyProjectWorkspaces: Workspace[]
  ownedByCurrentUser: boolean
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function extractDiscoveredModels(
  items: readonly AutomationInventoryItem[],
  machineId: string,
  harnessId: string,
): DiscoveredModelOption[] {
  if (!machineId || !harnessId) return []
  const expectedKey = `${machineId}:${harnessId}`
  const match = items.find((item) => {
    if (item.id === expectedKey) return true
    const attrs = item.attributes
    return attrs?.machineId === machineId && attrs?.harnessId === harnessId
  })
  if (!match) return []
  const rawModels = match.attributes?.models
  if (!Array.isArray(rawModels)) return []
  const out: DiscoveredModelOption[] = []
  const seen = new Set<string>()
  for (const entry of rawModels) {
    let id = ''
    let name = ''
    if (typeof entry === 'string') {
      id = entry.trim()
      name = id
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>
      if (typeof record.id === 'string') id = record.id.trim()
      if (typeof record.name === 'string') name = record.name.trim()
      if (!name) name = id
    }
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, name })
  }
  return out
}

function pickPreferredHarness(harnesses: readonly string[], projectDefault?: string): string {
  if (projectDefault && harnesses.includes(projectDefault)) return projectDefault
  for (const preferred of PREFERRED_HARNESSES) {
    if (harnesses.includes(preferred)) return preferred
  }
  return harnesses[0] ?? ''
}

function sortWorkspaces(list: readonly Workspace[]): Workspace[] {
  return [...list].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'main' ? -1 : 1
    if (a.kind === 'main' && Boolean(a.isDefault) !== Boolean(b.isDefault)) {
      return a.isDefault ? -1 : 1
    }
    return a.name.localeCompare(b.name)
  })
}

export type AutomationConfigAgentModalProps = {
  api: PlatformApi
  scope: ScopeRef
  projects?: readonly Project[]
  discoveredMachines: readonly AutomationInventoryItem[]
  platformMachines?: readonly Machine[]
  workspaces?: readonly Workspace[]
  projectDetails?: Readonly<Record<string, ProjectDetail>>
  onCreated: (sessionId: string) => void
  onClose: () => void
}

export function AutomationConfigAgentModal({
  api,
  scope,
  projects = [],
  discoveredMachines,
  platformMachines = [],
  workspaces = [],
  projectDetails,
  onCreated,
  onClose,
}: AutomationConfigAgentModalProps) {
  const formId = useId()
  const toast = useToast()
  const activeProject = useMemo(
    () => (scope.scope === 'project' && scope.id ? projects.find((p) => p.id === scope.id) : undefined),
    [projects, scope],
  )

  const [fetchedMachines, setFetchedMachines] = useState<Machine[]>([])
  const [loadingMachines, setLoadingMachines] = useState(
    () => platformMachines.length === 0 && typeof api.machines === 'function',
  )
  const [modelsInventory, setModelsInventory] = useState<AutomationInventoryItem[]>([])
  const [loadingModels, setLoadingModels] = useState(
    () => typeof api.discoverAutomation === 'function',
  )

  const [machineId, setMachineId] = useState('')
  const [harnessId, setHarnessId] = useState('')
  const [modelId, setModelId] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [rootCwd, setRootCwd] = useState('')
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const modelTouchedRef = useRef(false)

  useEffect(() => {
    if (platformMachines.length > 0 || typeof api.machines !== 'function') {
      setLoadingMachines(false)
      return
    }
    const controller = new AbortController()
    setLoadingMachines(true)
    void api
      .machines(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setFetchedMachines(list)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFetchedMachines([])
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMachines(false)
      })
    return () => controller.abort()
  }, [api, platformMachines.length])

  useEffect(() => {
    if (typeof api.discoverAutomation !== 'function') {
      setLoadingModels(false)
      return
    }
    const controller = new AbortController()
    setLoadingModels(true)
    void api
      .discoverAutomation(
        {
          scope: scope.scope,
          ...(scope.id ? { scopeId: scope.id } : {}),
          kind: 'models',
        },
        controller.signal,
      )
      .then((inv) => {
        if (!controller.signal.aborted) setModelsInventory(inv.items)
      })
      .catch(() => {
        if (!controller.signal.aborted) setModelsInventory([])
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingModels(false)
      })
    return () => controller.abort()
  }, [api, scope.scope, scope.id])

  const allPlatformMachines = platformMachines.length > 0 ? platformMachines : fetchedMachines

  const candidates: MachineCandidate[] = useMemo(() => {
    const byId = new Map<string, Machine>()
    for (const machine of allPlatformMachines) {
      byId.set(machine.id, machine)
    }
    const currentUserId = api.currentUser?.id
    const readyWorkspaces = workspaces.filter((ws) => ws.status === 'ready')

    const buildCandidate = (
      id: string,
      name: string,
      harnesses: string[],
      os: string | undefined,
      fallbackRoots: string[],
    ): MachineCandidate => {
      const full = byId.get(id)
      const roots = (full?.roots?.filter((r) => r.trim()) ?? []).length > 0
        ? full!.roots.filter((r) => r.trim())
        : fallbackRoots
      const readyProjectWorkspaces =
        scope.scope === 'project' && scope.id
          ? sortWorkspaces(
              readyWorkspaces.filter(
                (ws) => ws.machineId === id && ws.projectId === scope.id && !ws.isPersonal,
              ),
            )
          : []
      const ownedByCurrentUser =
        !currentUserId || !full?.ownerId || full.ownerId === currentUserId
      return {
        id,
        name: name || full?.name || id,
        os: os || full?.os,
        harnesses,
        roots,
        readyProjectWorkspaces,
        ownedByCurrentUser,
      }
    }

    const fromDiscovered: MachineCandidate[] = []
    for (const item of discoveredMachines) {
      const attrs = extractMachineAttributes(item.attributes)
      const full = byId.get(item.id)
      const isOnline = attrs.online !== false && (full ? full.online && !full.revoked : true)
      const harnesses =
        attrs.harnesses.length > 0
          ? attrs.harnesses
          : (full?.harnesses.filter((h) => h.available).map((h) => h.id) ?? [])
      if (!isOnline || harnesses.length === 0) continue
      fromDiscovered.push(
        buildCandidate(
          item.id,
          item.name,
          harnesses,
          attrs.os,
          readStringArray(item.attributes?.roots),
        ),
      )
    }

    if (fromDiscovered.length > 0) return fromDiscovered

    const fallback: MachineCandidate[] = []
    for (const machine of allPlatformMachines) {
      if (!machine.online || machine.revoked) continue
      const harnesses = machine.harnesses.filter((h) => h.available).map((h) => h.id)
      if (harnesses.length === 0) continue
      fallback.push(buildCandidate(machine.id, machine.name, harnesses, machine.os, []))
    }
    return fallback
  }, [allPlatformMachines, api.currentUser?.id, discoveredMachines, scope.id, scope.scope, workspaces])

  useEffect(() => {
    if (candidates.length === 0) {
      setMachineId('')
      return
    }
    setMachineId((current) => {
      if (current && candidates.some((c) => c.id === current)) return current
      if (scope.scope === 'project') {
        const preferredProjMachine = activeProject?.defaultMachineId
          ? candidates.find(
              (c) => c.id === activeProject.defaultMachineId && c.readyProjectWorkspaces.length > 0,
            )
          : undefined
        if (preferredProjMachine) return preferredProjMachine.id
        const withWorkspace = candidates.find((c) => c.readyProjectWorkspaces.length > 0)
        if (withWorkspace) return withWorkspace.id
      }
      const ownedWithRoot = candidates.find((c) => c.ownedByCurrentUser && c.roots.length > 0)
      if (ownedWithRoot) return ownedWithRoot.id
      const withRoot = candidates.find((c) => c.roots.length > 0)
      if (withRoot) return withRoot.id
      return candidates[0].id
    })
  }, [activeProject?.defaultMachineId, candidates, scope.scope])

  const selectedCandidate = useMemo(
    () => candidates.find((c) => c.id === machineId),
    [candidates, machineId],
  )

  useEffect(() => {
    if (!selectedCandidate) {
      setHarnessId('')
      return
    }
    setHarnessId((current) => {
      if (current && selectedCandidate.harnesses.includes(current)) return current
      modelTouchedRef.current = false
      return pickPreferredHarness(selectedCandidate.harnesses, activeProject?.defaultHarnessId)
    })
  }, [selectedCandidate, activeProject?.defaultHarnessId])

  const discoveredModels = useMemo(
    () => extractDiscoveredModels(modelsInventory, machineId, harnessId),
    [modelsInventory, machineId, harnessId],
  )

  useEffect(() => {
    if (discoveredModels.length === 0) {
      if (!modelTouchedRef.current) setModelId('')
      return
    }
    setModelId((current) => {
      if (modelTouchedRef.current) {
        if (!current || discoveredModels.some((m) => m.id === current)) return current
      }
      if (activeProject?.defaultModelId && discoveredModels.some((m) => m.id === activeProject.defaultModelId)) {
        return activeProject.defaultModelId
      }
      return discoveredModels[0].id
    })
  }, [discoveredModels, activeProject?.defaultModelId])

  const locationFallbackCwd = useMemo(() => {
    if (scope.scope !== 'project' || !scope.id || !selectedCandidate) return ''
    const locations = projectDetails?.[scope.id]?.locations ?? []
    const match = locations.find((loc) => loc.machineId === selectedCandidate.id && loc.cwd.trim())
    return match?.cwd.trim() ?? ''
  }, [projectDetails, scope.id, scope.scope, selectedCandidate])

  useEffect(() => {
    if (!selectedCandidate) {
      setWorkspaceId('')
      setRootCwd('')
      return
    }
    if (selectedCandidate.readyProjectWorkspaces.length > 0) {
      setWorkspaceId((current) =>
        current && selectedCandidate.readyProjectWorkspaces.some((ws) => ws.id === current)
          ? current
          : selectedCandidate.readyProjectWorkspaces[0].id,
      )
      setRootCwd('')
    } else {
      setWorkspaceId('')
      setRootCwd((current) => {
        if (current && selectedCandidate.roots.includes(current)) return current
        return selectedCandidate.roots[0] ?? locationFallbackCwd
      })
    }
  }, [selectedCandidate, locationFallbackCwd])

  const selectedWorkspace = useMemo(
    () => selectedCandidate?.readyProjectWorkspaces.find((ws) => ws.id === workspaceId),
    [selectedCandidate, workspaceId],
  )

  const resolvedProjectId = scope.scope === 'project' ? scope.id : undefined
  const resolvedWorkspaceId = selectedWorkspace?.id
  const resolvedCwd = selectedWorkspace?.path || rootCwd

  const scopeLabel = useMemo(() => {
    if (scope.scope === 'system') return '系统全局'
    if (scope.scope === 'project' && scope.id) {
      return activeProject ? `项目 · ${activeProject.name}` : `项目 · ${scope.id}`
    }
    return '个人空间'
  }, [activeProject, scope])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!selectedCandidate || !harnessId.trim()) {
      setError('请选择可用的在线机器与执行引擎。')
      return
    }
    if (!resolvedCwd.trim()) {
      setError('未检测到所选机器的可用授权目录，请确认机器目录配置或切换其他机器。')
      return
    }
    const trimmedModel = modelId.trim()
    const payload: CreateSessionInput = {
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
      ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
      machineId: selectedCandidate.id,
      harnessId: harnessId.trim(),
      ...(trimmedModel ? { modelId: trimmedModel } : {}),
      cwd: resolvedCwd.trim(),
      title: '自动化配置助手',
      automationScopes: ['automation_config'],
      automationTargetScope: scope.scope === 'system' ? 'global' : scope.scope,
      autoApprove: true,
    }

    setBusy(true)
    setError(null)
    try {
      const created = await api.createSession(payload)
      const trimmedPrompt = prompt.trim()
      if (trimmedPrompt && typeof api.sendMessage === 'function') {
        const scopeHint =
          scope.scope === 'project' && scope.id
            ? `目标作用域：project (${scope.id})${activeProject ? `（${activeProject.name}）` : ''}`
            : scope.scope === 'system'
              ? '目标作用域：system'
              : ''
        const text = [trimmedPrompt, scopeHint, AUTOMATION_AGENT_GUIDE].filter(Boolean).join('\n\n')
        try {
          await api.sendMessage(created.id, { text })
        } catch (sendCaught) {
          toast.error(`配置会话已创建，但发送初始需求失败：${errorMessage(sendCaught)}`)
        }
      }
      onClose()
      onCreated(created.id)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="用 Agent 对话配置" close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Notice tone="info">
          将以 <strong className="font-medium text-foreground">{scopeLabel}</strong> 为目标拉起具备自动化配置权限（<code className="mono">automation_config</code>）的对话会话，由 Agent 盘点可用资产并生成待审批配置草案。
        </Notice>

        {candidates.length === 0 ? (
          loadingMachines ? (
            <p className="muted-note" role="status">正在发现当前作用域的在线机器…</p>
          ) : (
            <Notice tone="warning">
              当前作用域暂无在线且具备可用引擎的机器节点，请先在「设备」中确认节点在线后再试。
            </Notice>
          )
        ) : (
          <>
            <FormField label="执行机器" required>
              <Select
                value={machineId}
                disabled={busy}
                onValueChange={(value) => {
                  setMachineId(value)
                  modelTouchedRef.current = false
                  setError(null)
                }}
              >
                <SelectTrigger aria-label="配置会话执行机器">
                  <SelectValue placeholder="选择在线机器" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.name}
                      {candidate.os ? ` · ${candidate.os}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>

            <FormField label="执行引擎" required>
              <Select
                value={harnessId}
                disabled={busy || !selectedCandidate}
                onValueChange={(value) => {
                  setHarnessId(value)
                  modelTouchedRef.current = false
                  setError(null)
                }}
              >
                <SelectTrigger aria-label="配置会话执行引擎">
                  <SelectValue placeholder="选择引擎" />
                </SelectTrigger>
                <SelectContent>
                  {(selectedCandidate?.harnesses ?? []).map((hid) => (
                    <SelectItem key={hid} value={hid}>
                      {hid}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>

            <FormField label="模型（选填）" htmlFor={`${formId}-model`}>
              {discoveredModels.length > 0 ? (
                <Select
                  value={modelId || DEFAULT_MODEL}
                  disabled={busy}
                  onValueChange={(value) => {
                    modelTouchedRef.current = true
                    setModelId(value === DEFAULT_MODEL ? '' : value)
                    setError(null)
                  }}
                >
                  <SelectTrigger aria-label="配置会话模型">
                    <SelectValue placeholder="使用引擎默认模型" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_MODEL}>使用引擎默认模型</SelectItem>
                    {discoveredModels.map((model) => (
                      <SelectItem key={model.id} value={model.id}>
                        {model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={`${formId}-model`}
                  value={modelId}
                  disabled={busy}
                  placeholder={loadingModels ? '正在读取可用模型…（可留空使用默认）' : '留空使用引擎默认模型'}
                  onChange={(event) => {
                    modelTouchedRef.current = true
                    setModelId(event.target.value)
                    setError(null)
                  }}
                />
              )}
            </FormField>

            {selectedCandidate ? (
              selectedCandidate.readyProjectWorkspaces.length > 1 ? (
                <FormField label="项目工作区" required>
                  <Select
                    value={workspaceId}
                    disabled={busy}
                    onValueChange={(value) => {
                      setWorkspaceId(value)
                      setError(null)
                    }}
                  >
                    <SelectTrigger aria-label="配置会话工作区">
                      <SelectValue placeholder="选择工作区" />
                    </SelectTrigger>
                    <SelectContent>
                      {selectedCandidate.readyProjectWorkspaces.map((ws) => (
                        <SelectItem key={ws.id} value={ws.id}>
                          {ws.name}
                          {ws.branchName ? ` (${ws.branchName})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              ) : !selectedWorkspace && selectedCandidate.roots.length > 1 ? (
                <FormField label="工作目录" required>
                  <Select
                    value={rootCwd}
                    disabled={busy}
                    onValueChange={(value) => {
                      setRootCwd(value)
                      setError(null)
                    }}
                  >
                    <SelectTrigger aria-label="配置会话工作目录">
                      <SelectValue placeholder="选择授权目录" />
                    </SelectTrigger>
                    <SelectContent>
                      {selectedCandidate.roots.map((dir) => (
                        <SelectItem key={dir} value={dir}>
                          {dir}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              ) : resolvedCwd ? (
                <div className="grid gap-1 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <FolderOpen size={13} aria-hidden="true" />
                    <span className="truncate">
                      {selectedWorkspace
                        ? `工作区：${selectedWorkspace.name} · ${resolvedCwd}`
                        : `工作目录：${resolvedCwd}`}
                    </span>
                  </div>
                  {scope.scope === 'project' && !selectedWorkspace ? (
                    <p className="muted-note">
                      当前项目在该机器暂无就绪工作区，将在机器授权目录下启动配置会话并针对该项目作用域起草配置。
                    </p>
                  ) : null}
                </div>
              ) : loadingMachines ? (
                <p className="muted-note" role="status">正在解析机器授权目录…</p>
              ) : (
                <Notice tone="warning">
                  未检测到所选机器的可用授权目录，请确认该机器已配置工作目录或切换其他在线机器。
                </Notice>
              )
            ) : null}

            <FormField label="配置需求描述" htmlFor={`${formId}-prompt`}>
              <Textarea
                id={`${formId}-prompt`}
                rows={4}
                disabled={busy}
                placeholder="例如：帮我规划并起草一条新的自动化协议…"
                value={prompt}
                onChange={(event) => {
                  setPrompt(event.target.value)
                  setError(null)
                }}
              />
            </FormField>
          </>
        )}

        <div className="dialog-actions">
          <UIButton type="button" variant="ghost" disabled={busy} onClick={onClose}>
            取消
          </UIButton>
          <UIButton
            type="submit"
            variant="default"
            disabled={
              busy ||
              loadingMachines ||
              candidates.length === 0 ||
              !selectedCandidate ||
              !harnessId.trim() ||
              !resolvedCwd.trim()
            }
          >
            <Sparkles size={13} />
            {busy ? '正在启动对话…' : '开始对话配置'}
          </UIButton>
        </div>
      </form>
    </Modal>
  )
}
