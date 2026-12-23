import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CornerLeftUp, Folder, FolderOpen, GitBranch } from 'lucide-react'
import {
  Badge,
  Checkbox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  UIButton,
} from '@/components/ui'
import type { PlatformApi } from './api'
import type { DeviceProfile } from './device-resource-contract'
import { deviceTypeLabels } from './device-resource-contract'
import { DeviceIcon } from './device-icon'
import { FormField, SwitchControl } from './form-controls'
import { harnessLabel } from './harness-label'
import {
  buildResidentAgentTree,
  collectDescendantIds,
  flattenResidentAgentTree,
  parentPathOf,
  RESIDENT_DEVICE_MODE_OPTIONS,
  ResidentPermissionBox,
  ResidentRoleIcon,
} from './resident-agent-helpers'
import type {
  CreateResidentAgentInput,
  InspectResult,
  Machine,
  Model,
  NativeConfigOption,
  ProjectBoundDeviceMode,
  ResidentAgent,
  ResidentMemoryAccess,
  Session,
  ResidentAgentRoleKind,
  ResidentAgentScope,
  ResidentAutomationScope,
  UpdateResidentAgentInput,
  WorkspaceProbeResponse,
} from './types'
import {
  residentAgentRoleKindLabels,
  residentAgentRoleKinds,
  residentAutomationScopes,
} from './types'
import { Button, Modal, Notice, SegmentedControl } from './ui'
import { errorMessage } from './use-platform'
import './resident-agents.css'

export {
  buildResidentAgentTree,
  flattenResidentAgentTree,
  RESIDENT_DEVICE_MODE_OPTIONS,
  ResidentRoleIcon,
  ResidentScopeIcon,
  RolloverResidentAgentModal,
} from './resident-agent-helpers'
export type { ResidentAgentTreeNode } from './resident-agent-helpers'

const AUTO_OPTION = '__auto__'
const ROOT_PARENT_OPTION = '__root__'
const CUSTOM_MODEL_OPTION = '__custom_model__'

export type ResidentAgentSubmitOptions = {
  rolloverAfterSave?: boolean
}

type ModalProps = {
  scope: ResidentAgentScope
  projectId?: string
  projectName?: string
  api?: Pick<PlatformApi, 'memoryScopes'>
  bindSession?: Session
  editingAgent?: ResidentAgent | null
  permissionsOnly?: boolean
  initialParentAgentId?: string
  siblingAgents: readonly ResidentAgent[]
  machines: readonly Machine[]
  devices?: readonly DeviceProfile[]
  defaultMachineId?: string
  defaultHarnessId?: string
  defaultModelId?: string
  defaultCwd?: string
  onInspectCatalog?: (
    machineId: string,
    harnessId: string,
    cwd: string,
    signal?: AbortSignal,
  ) => Promise<InspectResult>
  onProbeWorkspace?: (
    machineId: string,
    input?: { cwd?: string; projectId?: string },
    signal?: AbortSignal,
  ) => Promise<WorkspaceProbeResponse>
  onClose: () => void
  onSubmit: (
    payload: CreateResidentAgentInput | UpdateResidentAgentInput,
    editingId?: string,
    options?: ResidentAgentSubmitOptions,
  ) => Promise<void>
}

export function ResidentAgentModal({
  scope,
  projectId,
  projectName,
  api,
  bindSession,
  editingAgent = null,
  permissionsOnly = false,
  initialParentAgentId = '',
  siblingAgents,
  machines: allMachines,
  devices = [],
  defaultMachineId = '',
  defaultHarnessId = '',
  defaultModelId = '',
  defaultCwd = '',
  onInspectCatalog,
  onProbeWorkspace,
  onClose,
  onSubmit,
}: ModalProps) {
  const formId = useId()
  const isEdit = Boolean(editingAgent)
  const bindingChild = Boolean(bindSession?.parentSessionId || bindSession?.delegationDepth)
  const machines = useMemo(() => allMachines.filter(m => m.kind !== 'kubernetes_cluster'), [allMachines])
  const initialMachine = machines.some(m => m.id === defaultMachineId) ? defaultMachineId : ''

  const [name, setName] = useState(editingAgent?.name ?? (bindSession ? Array.from(bindSession.title).slice(0, 32).join('') : ''))
  const [roleKind, setRoleKind] = useState<ResidentAgentRoleKind>(
    editingAgent?.roleKind ?? (!bindingChild && scope === 'personal' ? 'router' : 'specialist'),
  )
  const [parentAgentId, setParentAgentId] = useState(editingAgent?.parentAgentId ?? initialParentAgentId)
  const [description, setDescription] = useState(editingAgent?.description ?? '')
  const [instructions, setInstructions] = useState(editingAgent?.instructions ?? '')
  const [machineId, setMachineId] = useState(editingAgent?.machineId ?? (isEdit ? '' : initialMachine))
  const [cwd, setCwd] = useState(editingAgent?.cwd ?? '')
  const [harnessId, setHarnessId] = useState(editingAgent?.harnessId ?? (isEdit ? '' : defaultHarnessId))
  const [modelId, setModelId] = useState(editingAgent?.modelId ?? (isEdit ? '' : defaultModelId))
  const [customModelInputOpen, setCustomModelInputOpen] = useState(false)
  const [configOptions, setConfigOptions] = useState<Record<string, string>>(() => ({
    ...(editingAgent?.configOptions ?? {}),
  }))
  const [defaultWorktree, setDefaultWorktree] = useState(Boolean(editingAgent?.defaultWorktree))
  const [enabled, setEnabled] = useState(editingAgent ? editingAgent.enabled : true)
  const [sortOrder, setSortOrder] = useState(String(editingAgent?.sortOrder ?? 0))
  const [openSession, setOpenSession] = useState(!isEdit)
  const [rolloverAfterSave, setRolloverAfterSave] = useState(false)
  const [automationScopes, setAutomationScopes] = useState<string[]>(() => [
    ...(editingAgent?.automationScopes ?? []),
  ])
  const [boundModes, setBoundModes] = useState<Record<string, ProjectBoundDeviceMode>>(() => {
    const initial: Record<string, ProjectBoundDeviceMode> = {}
    for (const entry of editingAgent?.boundDevices ?? []) {
      initial[entry.deviceId] = entry.mode
    }
    return initial
  })

  const [catalogModels, setCatalogModels] = useState<Model[]>([])
  const [catalogTopOptions, setCatalogTopOptions] = useState<NativeConfigOption[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const inspectRef = useRef(onInspectCatalog)
  inspectRef.current = onInspectCatalog

  const [dirBrowserOpen, setDirBrowserOpen] = useState(false)
  const [browseCwd, setBrowseCwd] = useState('')
  const [probeData, setProbeData] = useState<WorkspaceProbeResponse | null>(null)
  const [probeLoading, setProbeLoading] = useState(false)
  const [probeError, setProbeError] = useState<string | null>(null)
  const probeRef = useRef(onProbeWorkspace)
  probeRef.current = onProbeWorkspace

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedMachine = useMemo(
    () => machines.find((m) => m.id === machineId),
    [machines, machineId],
  )
  const selectedMachineId = selectedMachine?.id ?? ''
  const selectedMachineOnline = Boolean(selectedMachine && selectedMachine.online && !selectedMachine.revoked)

  const hasInspectCatalog = !permissionsOnly && !bindSession && Boolean(onInspectCatalog)
  const candidateMachine = selectedMachineOnline
    ? selectedMachine
    : machines.find((m) => m.online && !m.revoked)
  const catalogMachineId = hasInspectCatalog && candidateMachine ? candidateMachine.id : ''
  const catalogHarnessId = hasInspectCatalog && candidateMachine
    ? (harnessId
        ? (candidateMachine.harnesses.find((h) => h.id === harnessId && h.available)?.id ?? '')
        : (candidateMachine.harnesses.find((h) => h.available)?.id ?? ''))
    : ''
  const catalogCwd = hasInspectCatalog && candidateMachine
    ? (cwd.trim() || defaultCwd || candidateMachine.roots[0] || '')
    : ''

  useEffect(() => {
    const inspect = inspectRef.current
    if (!hasInspectCatalog || !inspect || !catalogMachineId || !catalogHarnessId || !catalogCwd) {
      setCatalogModels([])
      setCatalogTopOptions([])
      setCatalogLoading(false)
      return
    }
    const controller = new AbortController()
    setCatalogLoading(true)
    void inspect(catalogMachineId, catalogHarnessId, catalogCwd, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setCatalogModels((res.models ?? []).filter((m) => !m.hidden))
          setCatalogTopOptions(res.configOptions ?? [])
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCatalogModels([])
          setCatalogTopOptions([])
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false)
      })
    return () => controller.abort()
  }, [hasInspectCatalog, catalogMachineId, catalogHarnessId, catalogCwd])

  useEffect(() => {
    const probe = probeRef.current
    if (!dirBrowserOpen || !probe || !selectedMachineId || !selectedMachineOnline) {
      return
    }
    const controller = new AbortController()
    setProbeLoading(true)
    setProbeError(null)
    void probe(
      selectedMachineId,
      { ...(browseCwd ? { cwd: browseCwd } : {}), ...(projectId ? { projectId } : {}) },
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) setProbeData(res)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setProbeData(null)
          setProbeError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setProbeLoading(false)
      })
    return () => controller.abort()
  }, [dirBrowserOpen, selectedMachineId, selectedMachineOnline, browseCwd, projectId])

  const activeConfigOptions = useMemo<NativeConfigOption[]>(() => {
    const matchedModel = modelId ? catalogModels.find((m) => m.id === modelId) : catalogModels.find((m) => m.isDefault)
    const list = matchedModel?.configOptions?.length ? matchedModel.configOptions : catalogTopOptions
    return list.filter((opt) => opt.options.length > 0)
  }, [catalogModels, catalogTopOptions, modelId])

  const runtimeEnvChanged = useMemo(() => {
    if (!isEdit || !editingAgent?.activeSessionId) return false
    return (
      (machineId || '') !== (editingAgent.machineId ?? '') ||
      cwd.trim() !== (editingAgent.cwd ?? '') ||
      (harnessId || '') !== (editingAgent.harnessId ?? '')
    )
  }, [isEdit, editingAgent, machineId, cwd, harnessId])

  const flatSiblings = useMemo(() => flattenResidentAgentTree(buildResidentAgentTree(siblingAgents)), [siblingAgents])
  const blockedParentIds = useMemo(
    () => (editingAgent ? collectDescendantIds(editingAgent.id, siblingAgents) : new Set<string>()),
    [editingAgent, siblingAgents],
  )
  const parentOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [{ value: ROOT_PARENT_OPTION, label: '独立分身（无上级）' }]
    for (const node of flatSiblings) {
      if (blockedParentIds.has(node.agent.id)) continue
      if (node.depth >= 4) continue
      const indent = node.depth > 1 ? `${'— '.repeat(node.depth - 1)}` : ''
      opts.push({ value: node.agent.id, label: `${indent}${node.agent.name}` })
    }
    return opts
  }, [flatSiblings, blockedParentIds])

  const showParentField = !bindingChild && Boolean(parentAgentId || editingAgent?.parentAgentId || initialParentAgentId)

  const harnessItems = useMemo(() => {
    const seen = new Map<string, string>()
    const sourceMachines = selectedMachine ? [selectedMachine] : machines
    for (const machine of sourceMachines) {
      for (const h of machine.harnesses) {
        if (!seen.has(h.id)) seen.set(h.id, harnessLabel(h, machine.harnesses))
      }
    }
    if (harnessId && !seen.has(harnessId)) seen.set(harnessId, harnessId)
    return [...seen.entries()].map(([id, label]) => ({ id, label }))
  }, [machines, selectedMachine, harnessId])

  const modelItems = useMemo(() => {
    const seen = new Map<string, string>()
    for (const m of catalogModels) seen.set(m.id, m.name || m.id)
    const trimmed = modelId.trim()
    if (trimmed && !seen.has(trimmed)) seen.set(trimmed, trimmed)
    return [...seen.entries()].map(([id, label]) => ({ id, label }))
  }, [catalogModels, modelId])

  const deviceRows = useMemo(() => {
    const known = new Map(devices.map((d) => [d.id, d]))
    const rows: Array<{ id: string; name: string; type?: DeviceProfile['type']; endpoint: string }> = devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      endpoint: d.endpoint,
    }))
    for (const bound of editingAgent?.boundDevices ?? []) {
      if (!known.has(bound.deviceId)) {
        rows.push({
          id: bound.deviceId,
          name: bound.name || bound.deviceId,
          type: bound.type,
          endpoint: bound.endpoint || '已绑定设备',
        })
      }
    }
    return rows
  }, [devices, editingAgent?.boundDevices])

  const showDevicesSection = scope === 'personal' || scope === 'system' || deviceRows.length > 0
  const allowProjectDelegate = !bindingChild && !editingAgent?.restrictedAutomation && scope === 'personal' && !parentAgentId && roleKind === 'router'
  const showAutomationScopes = !bindingChild && !editingAgent?.restrictedAutomation &&
    (scope === 'personal' || roleKind === 'router' || (scope === 'project' && roleKind === 'specialist'))
  const [personalMemoryWrite, setPersonalMemoryWrite] = useState(editingAgent?.personalMemoryWrite ?? false)
  const [bindings, setBindings] = useState<NonNullable<ResidentMemoryAccess['memoryLibraryBindings']>>(editingAgent?.memoryLibraryBindings ?? [])
  const [libraries, setLibraries] = useState<Array<{ id: string; name: string }>>([])
  const [libraryError, setLibraryError] = useState('')
  useEffect(() => {
    if (bindingChild || !api?.memoryScopes || scope === 'system') return
    const request = new AbortController()
    void api.memoryScopes(request.signal).then(({ scopes }) => {
      if (!request.signal.aborted) setLibraries(scopes.flatMap(s => s.scope === 'library' && s.libraryId && s.role === 'owner' ? [{ id: s.libraryId, name: s.name }] : []))
    }).catch(error => {
      if (!request.signal.aborted) setLibraryError(errorMessage(error))
    })
    return () => request.abort()
  }, [api, bindingChild, scope])
  const libraryOptions = [...libraries, ...bindings.filter(b => !libraries.some(l => l.id === b.libraryId)).map(b => ({ id: b.libraryId, name: '已绑定的记忆库 · ' + b.libraryId }))]

  function toggleAutomationScope(item: ResidentAutomationScope, checked: boolean) {
    setAutomationScopes((prev) => {
      if (checked) return prev.includes(item) ? prev : [...prev, item]
      return prev.filter((entry) => entry !== item)
    })
  }

  function toggleDeviceBinding(deviceId: string, checked: boolean) {
    setBoundModes((prev) => {
      if (!checked) {
        if (!(deviceId in prev)) return prev
        const next = { ...prev }
        delete next[deviceId]
        return next
      }
      return { ...prev, [deviceId]: prev[deviceId] ?? 'ask' }
    })
  }

  const effectiveAutomationScopes = showAutomationScopes
    ? automationScopes.filter((entry) => (residentAutomationScopes as readonly string[]).includes(entry) && (entry !== 'project_delegate' || allowProjectDelegate))
    : []
  const previousScopes = editingAgent?.automationScopes ?? []
  const scopesChanged = showAutomationScopes && residentAutomationScopes.some(entry =>
    (entry !== 'project_delegate' || allowProjectDelegate || !permissionsOnly) &&
    effectiveAutomationScopes.includes(entry) !== previousScopes.includes(entry))
  // For project residents, [] denies all tools. Restore default project access when removing the opt-in.
  const restoreProjectAccess = scope === 'project' && previousScopes.length === 1 &&
    previousScopes[0] === 'automation_config' && !effectiveAutomationScopes.length
  const previousBindings = editingAgent?.memoryLibraryBindings ?? []
  const bindingsChanged = bindings.length !== previousBindings.length ||
    bindings.some(binding => !previousBindings.some(prev => binding.libraryId === prev.libraryId && binding.mode === prev.mode))
  const memoryAccess: ResidentMemoryAccess = {
    ...(bindingsChanged ? { memoryLibraryBindings: bindings } : {}),
    ...((allowProjectDelegate || !permissionsOnly) && (allowProjectDelegate && personalMemoryWrite) !== Boolean(editingAgent?.personalMemoryWrite)
      ? { personalMemoryWrite: allowProjectDelegate && personalMemoryWrite } : {}),
  }
  // Leave grants out of unrelated PATCHes so a concurrent revocation stays in effect.
  const permissions: UpdateResidentAgentInput = {
    ...memoryAccess,
    ...(scopesChanged ? { automationScopes: restoreProjectAccess ? null : effectiveAutomationScopes } : {}),
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!permissionsOnly && !trimmedName) {
      setError('请填写分身名称。')
      return
    }
    if (!permissionsOnly && new TextEncoder().encode(trimmedName).length > 128) {
      setError('分身名称不能超过 128 字节，请缩短名称。')
      return
    }
    const parsedSort = Math.trunc(Number(sortOrder) || 0)
    const clampedSort = Math.max(-1000000, Math.min(1000000, parsedSort))
    const boundDevices = Object.entries(boundModes).map(([deviceId, mode]) => ({ deviceId, mode }))
    const cleanedConfigOptions: Record<string, string> = {}
    for (const [key, val] of Object.entries(configOptions)) {
      if (key.trim() && val.trim()) cleanedConfigOptions[key.trim()] = val.trim()
    }
    const hasConfigOptions = Object.keys(cleanedConfigOptions).length > 0
    setBusy(true)
    setError(null)
    try {
      if (permissionsOnly) {
        if (!editingAgent || editingAgent.restrictedAutomation || !Object.keys(permissions).length) return
        await onSubmit(permissions, editingAgent.id)
      } else if (isEdit && editingAgent) {
        const patch: UpdateResidentAgentInput = {
          ...permissions,
          parentAgentId: parentAgentId || '',
          name: trimmedName,
          description: description.trim(),
          roleKind,
          instructions: instructions.trim(),
          enabled,
          sortOrder: clampedSort,
          machineId: machineId || '',
          cwd: cwd.trim(),
          harnessId: harnessId || '',
          modelId: modelId.trim(),
          ...(hasConfigOptions ? { configOptions: cleanedConfigOptions } : {}),
          defaultWorktree,
          boundDevices,
        }
        await onSubmit(patch, editingAgent.id, {
          rolloverAfterSave: runtimeEnvChanged && rolloverAfterSave,
        })
      } else {
        const input: CreateResidentAgentInput = {
          ...(!bindingChild ? memoryAccess : {}),
          scope,
          ...(scope === 'project' && projectId ? { projectId } : {}),
          ...(!bindingChild && parentAgentId ? { parentAgentId } : {}),
          name: trimmedName,
          ...(description.trim() ? { description: description.trim() } : {}),
          roleKind,
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          enabled,
          sortOrder: clampedSort,
          ...(bindSession ? { bindSessionId: bindSession.id } : {
            ...(machineId ? { machineId } : {}),
            ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
            ...(harnessId ? { harnessId } : {}),
            ...(modelId.trim() ? { modelId: modelId.trim() } : {}),
            ...(hasConfigOptions ? { configOptions: cleanedConfigOptions } : {}),
            defaultWorktree,
            openSession,
          }),
          ...(!bindingChild && boundDevices.length > 0 ? { boundDevices } : {}),
          ...(effectiveAutomationScopes.length > 0 ? { automationScopes: effectiveAutomationScopes } : {}),
        }
        await onSubmit(input)
      }
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const effectiveRoots = probeData?.roots?.length ? probeData.roots : (selectedMachine?.roots ?? [])
  const currentBrowseDir = probeData?.currentCwd || browseCwd
  const parentDir = currentBrowseDir ? parentPathOf(currentBrowseDir, effectiveRoots, selectedMachine?.os) : null

  return (
    <Modal
      title={permissionsOnly ? `分身权限 · ${editingAgent?.name ?? ''}` : bindSession ? '设为分身' : isEdit ? `配置分身 · ${editingAgent?.name ?? ''}` : '创建分身'}
      wide={!permissionsOnly}
      close={onClose}
      preventClose={busy}
    >
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        {!permissionsOnly && <>
        {bindSession ? (
          <Notice tone="info">
            沿用「{bindSession.title}」的对话、模型和工作区。设为分身后不会自动发消息。下次开启新对话时，分身会收到职责说明。
            {bindingChild && '子会话将成为专家分身，保留原来的派发关系，不增加设备、记忆库或自动化权限。'}
            {bindSession.residentManagement && '绑定后将撤销这条对话的分身管理权限。'}
          </Notice>
        ) : null}
        <div className={showParentField ? 'resident-modal-grid' : undefined}>
          <FormField label="名称" htmlFor={`${formId}-name`} required>
            <Input
              id={`${formId}-name`}
              autoFocus
              required
              maxLength={80}
              placeholder={
                scope === 'personal'
                  ? '例如，日程助手'
                  : scope === 'system'
                    ? '例如：平台集群守护'
                    : '例如，项目助手'
              }
              value={name}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
            />
          </FormField>

          {showParentField ? (
            <FormField label="上级分身">
              <Select
                value={parentAgentId || ROOT_PARENT_OPTION}
                disabled={busy}
                onValueChange={(val) => setParentAgentId(val === ROOT_PARENT_OPTION ? '' : val)}
              >
                <SelectTrigger aria-label="上级分身">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {parentOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          ) : null}
        </div>

        {!bindingChild && (
          <FormField label="职责定位" required>
            <SegmentedControl<ResidentAgentRoleKind>
              ariaLabel="职责定位"
              value={roleKind}
              options={residentAgentRoleKinds.map((kind) => ({
                value: kind,
                label: residentAgentRoleKindLabels[kind],
                icon: <ResidentRoleIcon roleKind={kind} size={13} />,
                disabled: busy,
              }))}
              onChange={setRoleKind}
            />
            {scope === 'project' && !parentAgentId && roleKind === 'router' && (
              <span className="field-hint">没有上级的路由分身中，排序最靠前的担任项目总控，接收个人分身转交的需求和上报的问题。</span>
            )}
          </FormField>
        )}

        <FormField label="简短说明" htmlFor={`${formId}-desc`}>
          <Input
            id={`${formId}-desc`}
            maxLength={200}
            placeholder="可选，用一句话说明负责什么"
            value={description}
            disabled={busy}
            onChange={(event) => setDescription(event.target.value)}
          />
        </FormField>

        <FormField label="职责说明" htmlFor={`${formId}-instructions`}>
          <Textarea
            id={`${formId}-instructions`}
            rows={3}
            placeholder="例如，跟进招聘项目，按周核对到期岗位。遇到来源冲突时先向我确认。"
            value={instructions}
            disabled={busy}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </FormField>

        {!bindSession ? <>
        <div className="resident-modal-grid">
          <FormField label="优先机器">
            <Select
              value={machineId || AUTO_OPTION}
              disabled={busy}
              onValueChange={(val) => {
                const next = val === AUTO_OPTION ? '' : val
                setMachineId(next)
                setDirBrowserOpen(false)
                setBrowseCwd('')
                setProbeData(null)
              }}
            >
              <SelectTrigger aria-label="优先机器">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_OPTION}>自动选择可用机器</SelectItem>
                {machines.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}{m.online && !m.revoked ? '' : '（离线）'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>

          <FormField label="执行引擎">
            <Select
              value={harnessId || AUTO_OPTION}
              disabled={busy}
              onValueChange={(val) => setHarnessId(val === AUTO_OPTION ? '' : val)}
            >
              <SelectTrigger aria-label="执行引擎">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_OPTION}>自动选择默认引擎</SelectItem>
                {harnessItems.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>

          <FormField label="工作目录（可选）" htmlFor={`${formId}-cwd`}>
            <div className="resident-cwd-row">
              <Input
                id={`${formId}-cwd`}
                className="mono"
                placeholder="留空则继承默认工作目录"
                value={cwd}
                disabled={busy}
                onChange={(event) => setCwd(event.target.value)}
              />
              {onProbeWorkspace && selectedMachineOnline ? (
                <UIButton
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-expanded={dirBrowserOpen}
                  onClick={() => {
                    setDirBrowserOpen((open) => {
                      const next = !open
                      if (next && cwd.trim()) setBrowseCwd(cwd.trim())
                      return next
                    })
                  }}
                >
                  <FolderOpen size={13} />
                  {dirBrowserOpen ? '收起目录' : '浏览目录'}
                </UIButton>
              ) : null}
            </div>
          </FormField>

          <FormField label="优先模型（可选）">
            <div className="resident-model-picker">
              <Select
                value={customModelInputOpen ? CUSTOM_MODEL_OPTION : (modelId.trim() || AUTO_OPTION)}
                disabled={busy}
                onValueChange={(val) => {
                  if (val === AUTO_OPTION) {
                    setCustomModelInputOpen(false)
                    setModelId('')
                  } else if (val === CUSTOM_MODEL_OPTION) {
                    setCustomModelInputOpen(true)
                  } else {
                    setCustomModelInputOpen(false)
                    setModelId(val)
                  }
                }}
              >
                <SelectTrigger aria-label="优先模型">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO_OPTION}>使用默认模型</SelectItem>
                  {modelItems.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_MODEL_OPTION}>手动输入其他模型…</SelectItem>
                </SelectContent>
              </Select>
              {customModelInputOpen ? (
                <Input
                  aria-label="自定义模型名称"
                  className="mono"
                  placeholder="输入模型标识，留空则使用默认模型"
                  value={modelId}
                  disabled={busy}
                  onChange={(event) => setModelId(event.target.value)}
                />
              ) : null}
              {catalogLoading ? <span className="field-hint">正在获取已发现模型…</span> : null}
            </div>
          </FormField>
        </div>

        {dirBrowserOpen && selectedMachineOnline && onProbeWorkspace ? (
          <div className="resident-dir-browser" aria-label="目录选择器">
            <div className="resident-dir-toolbar">
              <span className="resident-dir-path mono">
                <Folder size={13} aria-hidden="true" />
                <span>{currentBrowseDir || '允许根目录'}</span>
              </span>
              <div className="resident-dir-actions">
                {browseCwd ? (
                  <UIButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={probeLoading}
                    onClick={() => setBrowseCwd(parentDir ?? '')}
                  >
                    <CornerLeftUp size={13} />上级
                  </UIButton>
                ) : null}
                {currentBrowseDir ? (
                  <UIButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCwd(currentBrowseDir)
                      setDirBrowserOpen(false)
                    }}
                  >
                    选用当前目录
                  </UIButton>
                ) : null}
              </div>
            </div>
            {probeError ? <Notice tone="error">{probeError}</Notice> : null}
            {probeLoading ? (
              <p className="muted-note">正在读取目录…</p>
            ) : probeData && probeData.entries.length > 0 ? (
              <div className="resident-dir-list">
                {probeData.entries.map((entry) => (
                  <div key={entry.path} className="resident-dir-item">
                    <button
                      type="button"
                      className="resident-dir-enter"
                      onClick={() => setBrowseCwd(entry.path)}
                    >
                      <Folder size={13} aria-hidden="true" />
                      <span className="resident-dir-name">{entry.name}</span>
                      {entry.isGitRepo ? (
                        <Badge variant="secondary">
                          <GitBranch size={10} aria-hidden="true" />
                          {entry.gitBranch || 'Git'}
                        </Badge>
                      ) : null}
                    </button>
                    <UIButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setCwd(entry.path)
                        setDirBrowserOpen(false)
                      }}
                    >
                      选择
                    </UIButton>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted-note">当前目录下没有更多子目录。</p>
            )}
          </div>
        ) : null}

        {activeConfigOptions.length > 0 ? (
          <div className="resident-modal-grid">
            {activeConfigOptions.map((opt) => {
              const selectedVal = configOptions[opt.id] || AUTO_OPTION
              return (
                <FormField key={opt.id} label={opt.name || '思考强度'}>
                  <Select
                    value={selectedVal}
                    disabled={busy}
                    onValueChange={(nextVal) => {
                      setConfigOptions((prev) => {
                        const copy = { ...prev }
                        if (nextVal === AUTO_OPTION) delete copy[opt.id]
                        else copy[opt.id] = nextVal
                        return copy
                      })
                    }}
                  >
                    <SelectTrigger aria-label={opt.name || '思考强度'}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={AUTO_OPTION}>跟随默认档位</SelectItem>
                      {opt.options.map((choice) => (
                        <SelectItem key={choice.value} value={choice.value}>
                          {choice.name || choice.value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              )
            })}
          </div>
        ) : null}

        {runtimeEnvChanged ? (
          <div className="resident-rollover-prompt">
            <Notice tone="info">
              当前对话继续使用原来的运行环境。新配置会在下次开启对话时生效。
            </Notice>
            <label className="resident-checkbox-label" htmlFor={`${formId}-rollover-after-save`}>
              <Checkbox
                id={`${formId}-rollover-after-save`}
                checked={rolloverAfterSave}
                disabled={busy}
                onCheckedChange={(checked) => setRolloverAfterSave(checked === true)}
              />
              <span>保存后立即开启新对话</span>
            </label>
          </div>
        ) : null}

        <div className="resident-modal-grid">
          <FormField label="排序权重" htmlFor={`${formId}-sort`}>
            <Input
              id={`${formId}-sort`}
              type="number"
              min={-1000000}
              max={1000000}
              value={sortOrder}
              disabled={busy}
              onChange={(event) => setSortOrder(event.target.value)}
            />
            <span className="field-hint">数字越小越靠前</span>
          </FormField>
          <div className="resident-modal-switches">
            <SwitchControl
              checked={enabled}
              disabled={busy}
              onChange={(event) => setEnabled(event.target.checked)}
            >
              启用自动唤醒
            </SwitchControl>
            <SwitchControl
              checked={defaultWorktree}
              disabled={busy}
              onChange={(event) => setDefaultWorktree(event.target.checked)}
            >
              默认工作区隔离
            </SwitchControl>
            {!isEdit ? (
              <SwitchControl
                checked={openSession}
                disabled={busy}
                onChange={(event) => setOpenSession(event.target.checked)}
              >
                立即开启第一段对话
              </SwitchControl>
            ) : null}
          </div>
        </div>

        </> : null}

        </>}
        {!bindingChild && (
          <ResidentPermissionBox
            allowProjectDelegate={allowProjectDelegate}
            formId={formId}
            scope={scope}
            projectName={projectName}
            showAutomationScopes={showAutomationScopes}
            automationScopes={automationScopes}
            busy={busy}
            onToggleAutomationScope={toggleAutomationScope}
          />
        )}

        {allowProjectDelegate ? (
          <SwitchControl checked={personalMemoryWrite} disabled={busy} onChange={event => setPersonalMemoryWrite(event.target.checked)}>
            允许分身维护个人空间记忆
          </SwitchControl>
        ) : null}
        {libraryError ? <Notice tone="warning">读取独立记忆库失败，已有绑定将保留。{libraryError}</Notice> : null}
        {libraryOptions.length > 0 && (
          <details className="resident-libraries" open={bindings.length > 0 || undefined}>
            <summary>独立记忆库{bindings.length > 0 ? ' · 已绑定 ' + bindings.length : ''}</summary>
            <p className="field-hint">需要独立知识时再绑定。此授权随分身保留，项目其他会话不会因此获得权限。</p>
            {libraryOptions.map(lib => {
              const mode = bindings.find(b => b.libraryId === lib.id)?.mode
              return <div className="resident-library-row" key={lib.id}>
                <SwitchControl checked={Boolean(mode)} disabled={busy} onChange={event => setBindings(prev => event.target.checked
                  ? [...prev, { libraryId: lib.id, mode: 'read' }]
                  : prev.filter(b => b.libraryId !== lib.id))}>{lib.name}</SwitchControl>
                {mode && <SwitchControl checked={mode === 'write'} disabled={busy} onChange={event => setBindings(prev => prev.map(b =>
                  b.libraryId === lib.id ? { ...b, mode: event.target.checked ? 'write' : 'read' } : b))}>允许写入</SwitchControl>}
              </div>
            })}
          </details>
        )}
        {showDevicesSection && !bindSession && !permissionsOnly ? (
          <FormField label="挂载远程连接设备">
            <span className="field-hint">
              {scope === 'personal'
                ? '勾选你名下的远程设备并指定权限档位，分身将获得相应的访问权限。'
                : '可选，为分身添加你名下的远程设备。'}
            </span>
            {deviceRows.length > 0 ? (
              <div className="resident-device-list" role="group" aria-label="挂载远程连接设备">
                {deviceRows.map((device) => {
                  const isBound = device.id in boundModes
                  const mode = boundModes[device.id] ?? 'ask'
                  const checkboxId = `${formId}-dev-${device.id}`
                  return (
                    <div key={device.id} className={`resident-device-row${isBound ? ' is-bound' : ''}`}>
                      <label className="resident-device-check" htmlFor={checkboxId}>
                        <Checkbox
                          id={checkboxId}
                          checked={isBound}
                          disabled={busy}
                          onCheckedChange={(state) => toggleDeviceBinding(device.id, state === true)}
                        />
                        {device.type ? <DeviceIcon type={device.type} size={14} /> : null}
                        <span className="resident-device-info">
                          <span className="resident-device-name">{device.name}</span>
                          <span className="resident-device-sub">
                            {device.type ? `${deviceTypeLabels[device.type]} · ` : ''}{device.endpoint}
                          </span>
                        </span>
                      </label>
                      {isBound ? (
                        <div className="resident-device-mode">
                          <Select
                            value={mode}
                            disabled={busy}
                            onValueChange={(nextMode) =>
                              setBoundModes((prev) => ({ ...prev, [device.id]: nextMode as ProjectBoundDeviceMode }))
                            }
                          >
                            <SelectTrigger size="sm" aria-label={`${device.name} 权限档位`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {RESIDENT_DEVICE_MODE_OPTIONS.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="muted-note">暂无名下远程设备，可先在「设备」模块添加远程连接。</p>
            )}
          </FormField>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || (permissionsOnly ? !Object.keys(permissions).length : !name.trim())}>
            {busy ? '保存中…' : permissionsOnly ? '保存权限' : bindSession ? '确认绑定' : isEdit ? '保存配置' : '创建分身'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
