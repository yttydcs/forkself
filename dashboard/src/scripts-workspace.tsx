import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Clock,
  Code2,
  Eye,
  EyeOff,
  FileCode2,
  FolderKanban,
  GitBranch,
  GitCommitHorizontal,
  History,
  KeyRound,
  Lock,
  Menu,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { ContentEditor } from './content-editor'
import { FormField } from './form-controls'
import { MachineIcon } from './machine-icon'
import type { EventSource } from './message-contract'
import { NavTree, NavTreeItem } from './nav-tree'
import { RailSearch, SectionRail } from './section-rail'
import {
  AUTO_SCRIPT_MACHINE,
  COMMON_TIMEZONES,
  SCRIPT_STARTER_CODE,
  SCRIPT_TIMEOUT_DEFAULT_SECONDS,
  SCRIPT_TIMEOUT_MAX_SECONDS,
  SCRIPT_TIMEOUT_MIN_SECONDS,
  formatRunDuration,
  isScriptRunActive,
  isValidScriptCaseMetric,
  isValidScriptTimeoutSeconds,
  scriptCasePurposeCompactLabels,
  scriptCasePurposeLabels,
  scriptCasePurposes,
  scriptCasePurposeShortLabels,
  scriptConcurrencyPolicies,
  scriptConcurrencyPolicyLabels,
  scriptExecutionModeLabels,
  scriptExecutionModes,
  scriptRunTriggerLabels,
  scriptRuntimeLabels,
  scriptRuntimes,
  validEnvKey,
} from './script-contract'
import type {
  ScriptCasePurpose,
  ScriptConcurrencyPolicy,
  ScriptCreateInput,
  ScriptDetail,
  ScriptMilestoneDef,
  ScriptEnvVarInput,
  ScriptExecutionMode,
  ScriptPermissions,
  ScriptRun,
  ScriptRuntime,
  ScriptScope,
  ScriptSummary,
} from './script-contract'
import { ScriptRunLogViewer, ScriptStatusBadge } from './script-run-console'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine, Project } from './types'
import { ConfirmDialog, DiscardConfirmDialog, Modal, Notice, PresenceDot, Tooltip, time } from './ui'
import {
  Badge,
  Checkbox,
  Input,
  Separator,
  Skeleton,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  UIButton,
} from '@/components/ui'
import { errorMessage } from './use-platform'
import './scripts-workspace.css'

export type ScriptsFocusTarget = {
  nonce: number
  scriptId?: string
  projectId?: string
  tab?: 'editor' | 'runs'
  runId?: string
}

type ScriptsSelection =
  | { kind: 'personal'; scriptId?: string }
  | { kind: 'project'; projectId?: string; scriptId?: string }

type EnvVarDraft = {
  rowKey: string
  key: string
  value: string
  isSecret: boolean
  hadSavedSecret: boolean
  valueEdited: boolean
  revealed: boolean
}

type MilestoneDraft = {
  rowKey: string
  id: string
  label: string
}

const NO_FAILURE_SOURCE = '__none__'
const CASE_PURPOSE_NONE = '__none__'

type ScriptEditorDraft = {
  name: string
  description: string
  runtime: ScriptRuntime
  executionMode: ScriptExecutionMode
  branch: string
  machineId: string
  concurrencyPolicy: ScriptConcurrencyPolicy
  timeoutSeconds: string
  onFailureSourceId: string
  casePurpose: ScriptCasePurpose
  caseMetrics: string[]
  cronEnabled: boolean
  cronExpr: string
  cronTz: string
  code: string
  envVars: EnvVarDraft[]
  milestones: MilestoneDraft[]
}

type Props = {
  api?: PlatformApi
  active: boolean
  projects?: readonly Project[]
  machines?: readonly Machine[]
  hasLegacyCredential?: boolean
  onDirtyChange?: (dirty: boolean) => void
  focusTarget?: ScriptsFocusTarget | null
  onOpenRunInWorkspace?: (run: ScriptRun) => void
}

const runtimeOptions: ChoiceOption<ScriptRuntime>[] = scriptRuntimes.map((value) => ({
  value,
  label: scriptRuntimeLabels[value],
}))

const executionModeOptions: ChoiceOption<ScriptExecutionMode>[] = scriptExecutionModes.map((value) => ({
  value,
  label: scriptExecutionModeLabels[value],
}))

const concurrencyOptions: ChoiceOption<ScriptConcurrencyPolicy>[] = scriptConcurrencyPolicies.map((value) => ({
  value,
  label: scriptConcurrencyPolicyLabels[value],
}))

const casePurposeDescriptions: Record<ScriptCasePurpose, string> = {
  '': '仅支持手动、定时或事件触发',
  read_only: '只读排查、检查与验收，可用于 L0 协议',
  isolated_write: '在隔离工作树中修改代码，须在工作区运行',
  scoped_write: '受控外部写入，执行前须经人工审批门禁',
}

const casePurposeOptions: ChoiceOption<string>[] = scriptCasePurposes.map((value) => ({
  value: value === '' ? CASE_PURPOSE_NONE : value,
  label: value === '' ? scriptCasePurposeLabels[value] : `${scriptCasePurposeLabels[value]} (${value})`,
  description: casePurposeDescriptions[value],
}))

function toCasePurposeSelectValue(purpose: ScriptCasePurpose): string {
  return purpose === '' ? CASE_PURPOSE_NONE : purpose
}

function fromCasePurposeSelectValue(value: string): ScriptCasePurpose {
  if (value === 'read_only' || value === 'isolated_write' || value === 'scoped_write') return value
  return ''
}

function parsePendingCaseMetrics(
  existing: readonly string[],
  rawInput: string,
): { metrics: string[]; error?: string } {
  const tokens = rawInput
    .split(/[,，\n]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  const metrics = [...new Set([...existing, ...tokens])]
  if (metrics.length > 32) return { metrics, error: '最多可配置 32 个可信指标。' }
  for (const metric of metrics) {
    if (!isValidScriptCaseMetric(metric)) {
      return {
        metrics,
        error: `指标名「${metric}」格式无效，仅可含英文字母、数字、点、下划线与连字符（1–128 字符，不能为 . 或 ..）。`,
      }
    }
  }
  return { metrics }
}

function CaseMetricsEditor({
  id,
  metrics,
  inputValue,
  disabled,
  error,
  onInputChange,
  onChange,
  onErrorChange,
}: {
  id: string
  metrics: readonly string[]
  inputValue: string
  disabled: boolean
  error: string | null
  onInputChange: (value: string) => void
  onChange: (next: string[]) => void
  onErrorChange: (message: string | null) => void
}) {
  function commitInput() {
    const parsed = parsePendingCaseMetrics(metrics, inputValue)
    if (parsed.error) {
      onErrorChange(parsed.error)
      return
    }
    onErrorChange(null)
    if (parsed.metrics.length !== metrics.length) {
      onChange(parsed.metrics)
    }
    onInputChange('')
  }

  return (
    <FormField
      label="可信指标白名单（选填）"
      htmlFor={id}
      hint="脚本输出最后一行 JSON 中的同名数值会自动沉淀为可信指标，供规则门禁校验。"
    >
      <div className="scripts-metrics-editor">
        {metrics.length > 0 ? (
          <div className="scripts-metric-chips" role="list" aria-label="已配置可信指标">
            {metrics.map((metric) => (
              <span key={metric} role="listitem" className="scripts-metric-chip mono">
                <span>{metric}</span>
                {!disabled ? (
                  <button
                    type="button"
                    aria-label={`移除指标 ${metric}`}
                    onClick={() => {
                      onChange(metrics.filter((item) => item !== metric))
                      onErrorChange(null)
                    }}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}
        {!disabled ? (
          <div className="flex items-center gap-2">
            <Input
              id={id}
              className="font-mono text-xs"
              placeholder="输入指标名（支持逗号分隔），例如 latency_ms, error_count"
              value={inputValue}
              onChange={(event) => {
                onInputChange(event.target.value)
                if (error) onErrorChange(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitInput()
                }
              }}
            />
            <UIButton
              type="button"
              variant="outline"
              size="sm"
              disabled={!inputValue.trim()}
              onClick={commitInput}
            >
              <Plus size={13} />添加
            </UIButton>
          </div>
        ) : metrics.length === 0 ? (
          <p className="muted-note">未限制额外指标（仅沉淀退出码）</p>
        ) : null}
        {error ? <p className="text-xs text-destructive m-0">{error}</p> : null}
      </div>
    </FormField>
  )
}

const timezoneOptions: ChoiceOption<string>[] = COMMON_TIMEZONES.map((tz) => ({
  value: tz,
  label: tz,
}))

const CRON_PRESETS = [
  { label: '每 15 分钟', expr: '*/15 * * * *' },
  { label: '每小时', expr: '0 * * * *' },
  { label: '每天 09:00', expr: '0 9 * * *' },
  { label: '每周一 09:00', expr: '0 9 * * 1' },
] as const

function draftFromDetail(detail: ScriptDetail): ScriptEditorDraft {
  return {
    name: detail.name,
    description: detail.description,
    runtime: detail.runtime,
    executionMode: detail.executionMode,
    branch: detail.branch ?? '',
    machineId: detail.machineId ?? AUTO_SCRIPT_MACHINE,
    concurrencyPolicy: detail.concurrencyPolicy,
    timeoutSeconds: String(detail.timeoutSeconds || SCRIPT_TIMEOUT_DEFAULT_SECONDS),
    onFailureSourceId: detail.onFailureSourceId || NO_FAILURE_SOURCE,
    casePurpose: detail.casePurpose ?? '',
    caseMetrics: [...(detail.caseMetrics ?? [])],
    cronEnabled: detail.cronEnabled,
    cronExpr: detail.cronExpr ?? '',
    cronTz: detail.cronTz || 'Asia/Shanghai',
    code: detail.code,
    envVars: detail.envVars.map((item, idx) => ({
      rowKey: `env-${idx}-${item.key}`,
      key: item.key,
      value: item.isSecret ? '' : (item.value ?? ''),
      isSecret: item.isSecret,
      hadSavedSecret: Boolean(item.isSecret && item.hasValue),
      valueEdited: false,
      revealed: false,
    })),
    milestones: (detail.milestones ?? []).map((item, idx) => ({
      rowKey: `ms-${idx}-${item.id}`,
      id: item.id,
      label: item.label,
    })),
  }
}

function serializeDraftForDirty(draft: ScriptEditorDraft): string {
  return JSON.stringify({
    ...draft,
    envVars: draft.envVars.map(({ key, value, isSecret, hadSavedSecret, valueEdited }) => ({
      key,
      value,
      isSecret,
      hadSavedSecret,
      valueEdited,
    })),
    milestones: draft.milestones.map(({ id, label }) => ({ id, label })),
  })
}

function buildMachineOptions(machines: readonly Machine[]): ChoiceOption<string>[] {
  const activeMachines = machines.filter((m) => !m.revoked)
  return [
    { value: AUTO_SCRIPT_MACHINE, label: '自动分配在线设备' },
    ...activeMachines.map((machine) => {
      const online = machine.online && !machine.revoked
      const kindTag = machine.kind === 'kubernetes_cluster' ? '弹性集群' : machine.k8sNodeConfig ? '常用节点' : '常驻设备'
      return {
        value: machine.id,
        label: machine.name,
        description: `${kindTag} · ${online ? '在线' : '离线'}`,
        icon: (
          <span className="composer-machine-icon">
            <MachineIcon os={machine.os} kind={machine.kind} size={13} />
            <PresenceDot online={online} error={machine.revoked} label={online ? '在线' : '离线'} />
          </span>
        ),
      }
    }),
  ]
}

export function ScriptsWorkspace(props: Props) {
  return (
    <EnsureToastProvider>
      <ScriptsWorkspaceInner {...props} />
    </EnsureToastProvider>
  )
}

function CreateScriptModal({
  api,
  scope,
  projectId,
  scopeLabel,
  machineOptions,
  onClose,
  onCreated,
}: {
  api: PlatformApi
  scope: ScriptScope
  projectId?: string
  scopeLabel: string
  machineOptions: ChoiceOption<string>[]
  onClose: () => void
  onCreated: (script: ScriptDetail) => void
}) {
  const formId = useId()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [runtime, setRuntime] = useState<ScriptRuntime>('python')
  const [executionMode, setExecutionMode] = useState<ScriptExecutionMode>('inline')
  const [branch, setBranch] = useState('')
  const [machineId, setMachineId] = useState(AUTO_SCRIPT_MACHINE)
  const [concurrencyPolicy, setConcurrencyPolicy] = useState<ScriptConcurrencyPolicy>('queue')
  const [casePurpose, setCasePurpose] = useState<ScriptCasePurpose>('')
  const [caseMetrics, setCaseMetrics] = useState<string[]>([])
  const [caseMetricsInput, setCaseMetricsInput] = useState('')
  const [caseMetricsError, setCaseMetricsError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const modeOptions = useMemo(
    () => (scope === 'project' ? executionModeOptions : executionModeOptions.filter((opt) => opt.value === 'inline')),
    [scope],
  )

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('请填写脚本名称。')
      return
    }
    let resolvedMetrics = caseMetrics
    if (casePurpose && caseMetricsInput.trim()) {
      const parsed = parsePendingCaseMetrics(caseMetrics, caseMetricsInput)
      if (parsed.error) {
        setCaseMetricsError(parsed.error)
        return
      }
      resolvedMetrics = parsed.metrics
      setCaseMetrics(resolvedMetrics)
      setCaseMetricsInput('')
      setCaseMetricsError(null)
    }
    setBusy(true)
    setError(null)
    try {
      const payload: ScriptCreateInput = {
        scope,
        ...(scope === 'project' && projectId ? { projectId } : {}),
        name: trimmedName,
        ...(description.trim() ? { description: description.trim() } : {}),
        runtime,
        execMode: scope === 'project' ? executionMode : 'inline',
        ...(scope === 'project' && executionMode === 'repo' && branch.trim() ? { repoBranch: branch.trim() } : {}),
        ...(machineId && machineId !== AUTO_SCRIPT_MACHINE ? { machineId } : {}),
        concurrencyPolicy,
        timeoutSeconds: SCRIPT_TIMEOUT_DEFAULT_SECONDS,
        cronEnabled: false,
        ...(casePurpose ? { casePurpose } : {}),
        ...(casePurpose && resolvedMetrics.length > 0 ? { caseMetrics: resolvedMetrics } : {}),
        code: SCRIPT_STARTER_CODE[runtime],
      }
      const res = await api.createScript(payload)
      onCreated(res.script)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`新建脚本 · ${scopeLabel}`} close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <FormField label="名称" htmlFor={`${formId}-name`} required>
          <Input
            id={`${formId}-name`}
            autoFocus
            required
            maxLength={120}
            disabled={busy}
            placeholder="例如：每日报表同步、环境巡检"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
        </FormField>
        <FormField label="用途说明" htmlFor={`${formId}-desc`}>
          <Input
            id={`${formId}-desc`}
            maxLength={240}
            disabled={busy}
            placeholder="写一句脚本用途（选填）"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </FormField>
        <div className="scripts-form-grid">
          <FormField label="运行语言" required>
            <SelectControl label="运行语言" value={runtime} options={runtimeOptions} disabled={busy} onChange={setRuntime} />
          </FormField>
          <FormField label="运行方式" required>
            <SelectControl
              label="运行方式"
              value={executionMode}
              options={modeOptions}
              disabled={busy}
              onChange={setExecutionMode}
            />
          </FormField>
        </div>
        {scope === 'project' && executionMode === 'repo' ? (
          <FormField label="默认分支（选填）" htmlFor={`${formId}-branch`} hint="留空时使用项目仓库默认分支">
            <Input
              id={`${formId}-branch`}
              maxLength={120}
              disabled={busy}
              placeholder="例如：main"
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
            />
          </FormField>
        ) : null}
        <div className="scripts-form-grid">
          <FormField label="运行设备">
            <SelectControl label="运行设备" value={machineId} options={machineOptions} disabled={busy} onChange={setMachineId} />
          </FormField>
          <FormField label="重复触发时">
            <SelectControl
              label="重复触发时"
              value={concurrencyPolicy}
              options={concurrencyOptions}
              disabled={busy}
              onChange={setConcurrencyPolicy}
            />
          </FormField>
        </div>
        <div className="scripts-case-config-box">
          <FormField label="自动化（Case）用途">
            <SelectControl
              label="自动化（Case）用途"
              value={toCasePurposeSelectValue(casePurpose)}
              options={casePurposeOptions}
              disabled={busy}
              onChange={(next) => {
                const purpose = fromCasePurposeSelectValue(next)
                setCasePurpose(purpose)
                if (!purpose) setCaseMetricsError(null)
              }}
            />
          </FormField>
          {casePurpose ? (
            <CaseMetricsEditor
              id={`${formId}-case-metrics`}
              metrics={caseMetrics}
              inputValue={caseMetricsInput}
              disabled={busy}
              error={caseMetricsError}
              onInputChange={setCaseMetricsInput}
              onChange={setCaseMetrics}
              onErrorChange={setCaseMetricsError}
            />
          ) : null}
        </div>
        <div className="dialog-actions">
          <UIButton variant="ghost" disabled={busy} onClick={onClose}>取消</UIButton>
          <UIButton type="submit" variant="default" disabled={busy || !name.trim()}>
            {busy ? '创建中…' : '创建'}
          </UIButton>
        </div>
      </form>
    </Modal>
  )
}

function RunScriptModal({
  api,
  script,
  machineOptions,
  onClose,
  onStarted,
}: {
  api: PlatformApi
  script: ScriptDetail
  machineOptions: ChoiceOption<string>[]
  onClose: () => void
  onStarted: (run: ScriptRun) => void
}) {
  const formId = useId()
  const [inputJson, setInputJson] = useState('')
  const [branch, setBranch] = useState(script.branch ?? '')
  const [machineId, setMachineId] = useState(script.machineId ?? AUTO_SCRIPT_MACHINE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    let parsedInput: unknown
    const trimmed = inputJson.trim()
    if (trimmed) {
      try {
        parsedInput = JSON.parse(trimmed)
      } catch {
        setError('传入参数需要是合法的 JSON 格式，也可以留空。')
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.runScript(script.id, {
        ...(parsedInput !== undefined ? { input: parsedInput } : {}),
        ...(script.executionMode === 'repo' && branch.trim() ? { branch: branch.trim() } : {}),
        ...(machineId && machineId !== AUTO_SCRIPT_MACHINE ? { machineId } : {}),
      })
      onStarted(res.run)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`运行 · ${script.name}`} close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <FormField
          label="传入参数（JSON，选填）"
          htmlFor={`${formId}-input`}
          hint="脚本可从标准输入读取 JSON，也可通过 FORKSELF_EVENT_FILE 获取输入文件路径。"
        >
          <Textarea
            id={`${formId}-input`}
            className="min-h-[112px] font-mono text-xs"
            placeholder={'{\n  "dryRun": true\n}'}
            value={inputJson}
            disabled={busy}
            onChange={(event) => {
              setInputJson(event.target.value)
              setError(null)
            }}
          />
        </FormField>
        {script.executionMode === 'repo' ? (
          <FormField label="运行分支（选填）" htmlFor={`${formId}-branch`}>
            <Input
              id={`${formId}-branch`}
              placeholder="留空则使用默认分支"
              value={branch}
              disabled={busy}
              onChange={(event) => setBranch(event.target.value)}
            />
          </FormField>
        ) : null}
        <FormField label="运行设备">
          <SelectControl label="运行设备" value={machineId} options={machineOptions} disabled={busy} onChange={setMachineId} />
        </FormField>
        <div className="dialog-actions">
          <UIButton variant="ghost" disabled={busy} onClick={onClose}>取消</UIButton>
          <UIButton type="submit" variant="default" disabled={busy}>
            <Play size={14} />{busy ? '正在启动…' : '开始运行'}
          </UIButton>
        </div>
      </form>
    </Modal>
  )
}

function ScriptsWorkspaceInner({
  api,
  active,
  projects = [],
  machines = [],
  hasLegacyCredential = false,
  onDirtyChange,
  focusTarget,
  onOpenRunInWorkspace,
}: Props) {
  const toast = useToast()
  const formId = useId()
  const tabId = useId()
  const [selection, setSelection] = useState<ScriptsSelection>(() =>
    focusTarget?.projectId
      ? { kind: 'project', projectId: focusTarget.projectId, ...(focusTarget.scriptId ? { scriptId: focusTarget.scriptId } : {}) }
      : { kind: 'personal', ...(focusTarget?.scriptId ? { scriptId: focusTarget.scriptId } : {}) },
  )
  const [activeTab, setActiveTab] = useState<'editor' | 'runs'>(focusTarget?.tab ?? 'editor')
  const [filter, setFilter] = useState('')
  const [personalOpen, setPersonalOpen] = useState(true)
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [openProjectNodes, setOpenProjectNodes] = useState<Record<string, boolean>>({})
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)

  // Script lists & available event sources
  const [personalScripts, setPersonalScripts] = useState<ScriptSummary[]>([])
  const [projectScriptsByProject, setProjectScriptsByProject] = useState<Record<string, ScriptSummary[]>>({})
  const [scriptsRevision, setScriptsRevision] = useState(0)
  const [eventSources, setEventSources] = useState<EventSource[]>([])
  const [sourceError, setSourceError] = useState<string | null>(null)

  // Selected script detail & editor state
  const [detail, setDetail] = useState<ScriptDetail | null>(null)
  const [permissions, setPermissions] = useState<ScriptPermissions>({ canEdit: true, canRun: true })
  const [draft, setDraft] = useState<ScriptEditorDraft | null>(null)
  const [baselineHash, setBaselineHash] = useState('')
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [caseMetricsInput, setCaseMetricsInput] = useState('')
  const [caseMetricsError, setCaseMetricsError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Runs state
  const [runs, setRuns] = useState<ScriptRun[]>([])
  const [runsLoading, setRunsLoading] = useState(false)
  const [runsError, setRunsError] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(focusTarget?.runId ?? null)
  const [runsRevision, setRunsRevision] = useState(0)

  // Modals
  const [createTarget, setCreateTarget] = useState<{ scope: ScriptScope; projectId?: string; label: string } | null>(null)
  const [runModalOpen, setRunModalOpen] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pendingSelection, setPendingSelection] = useState<ScriptsSelection | null>(null)

  const searchInputRef = useRef<HTMLInputElement>(null)
  const pendingSearchFocusRef = useRef(false)
  const lastFocusNonceRef = useRef<number | null>(focusTarget?.nonce ?? null)

  const dirty = Boolean(
    detail &&
    draft &&
    (serializeDraftForDirty(draft) !== baselineHash || Boolean(draft.casePurpose && caseMetricsInput.trim())),
  )
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  useEffect(() => {
    onDirtyChange?.(dirty || saving)
  }, [dirty, saving, onDirtyChange])

  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])

  useEffect(() => {
    if (!active) setDrawer(false)
  }, [active])

  useEffect(() => {
    if (!railCollapsed && pendingSearchFocusRef.current) {
      pendingSearchFocusRef.current = false
      searchInputRef.current?.focus({ preventScroll: true })
    }
  }, [railCollapsed])

  // Handle external focusTarget navigation (e.g. from ProjectView)
  useEffect(() => {
    if (!focusTarget || focusTarget.nonce === lastFocusNonceRef.current) return
    lastFocusNonceRef.current = focusTarget.nonce
    const nextSel: ScriptsSelection = focusTarget.projectId
      ? { kind: 'project', projectId: focusTarget.projectId, ...(focusTarget.scriptId ? { scriptId: focusTarget.scriptId } : {}) }
      : { kind: 'personal', ...(focusTarget.scriptId ? { scriptId: focusTarget.scriptId } : {}) }
    if (nextSel.kind === 'project') {
      setProjectsOpen(true)
      if (nextSel.projectId) setOpenProjectNodes((prev) => ({ ...prev, [nextSel.projectId!]: true }))
    } else {
      setPersonalOpen(true)
    }
    if (dirtyRef.current) {
      setPendingSelection(nextSel)
    } else {
      setSelection(nextSel)
      setActiveTab(focusTarget.tab ?? 'editor')
      if (focusTarget.runId) setSelectedRunId(focusTarget.runId)
    }
    setScriptsRevision((n) => n + 1)
  }, [focusTarget])

  // Load script lists
  const projectIdsKey = projects.map((p) => p.id).join(',')
  useEffect(() => {
    if (!api || !active || hasLegacyCredential) return
    const controller = new AbortController()
    void api.scripts({ scope: 'personal' }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setPersonalScripts(res.scripts)
      })
      .catch(() => {
        // Ignore gracefully when scripts backend is unavailable.
      })
    for (const project of projects) {
      const pid = project.id
      void api.scripts({ scope: 'project', projectId: pid }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setProjectScriptsByProject((prev) => ({ ...prev, [pid]: res.scripts }))
          }
        })
        .catch(() => {
          // Ignore per-project list failure cleanly.
        })
    }
    return () => controller.abort()
  }, [api, active, hasLegacyCredential, projectIdsKey, scriptsRevision])

  const sourceScope = detail?.scope
  const sourceProjectId = detail?.projectId
  const currentUserId = api?.currentUser?.id
  const isSiteAdmin = Boolean(api?.currentUser?.isSiteAdmin)
  useEffect(() => {
    setSourceError(null)
    setEventSources([])
    if (!api || !active || hasLegacyCredential || !sourceScope ||
        (sourceScope === 'system' && !isSiteAdmin) || (sourceScope === 'project' && !sourceProjectId)) return
    const controller = new AbortController()
    void api.eventSources({ scope: sourceScope, projectId: sourceProjectId }, controller.signal)
      .then(({ sources }) => {
        if (!controller.signal.aborted) setEventSources(sources)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setSourceError(`事件源加载失败。 ${errorMessage(caught)}`)
      })
    return () => controller.abort()
  }, [api, active, hasLegacyCredential, sourceScope, sourceProjectId, currentUserId, isSiteAdmin, scriptsRevision])

  const selectedScriptId = selection.scriptId

  // Load selected script detail
  useEffect(() => {
    if (!api || !selectedScriptId || hasLegacyCredential) {
      setDetail(null)
      setDraft(null)
      setBaselineHash('')
      setDetailError(null)
      setCaseMetricsInput('')
      setCaseMetricsError(null)
      setDetailLoading(false)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    setDetailError(null)
    setCaseMetricsInput('')
    setCaseMetricsError(null)
    void api.script(selectedScriptId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setDetail(res.script)
        setPermissions(res.permissions)
        const nextDraft = draftFromDetail(res.script)
        setDraft(nextDraft)
        setBaselineHash(serializeDraftForDirty(nextDraft))
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setDetailError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [api, selectedScriptId, hasLegacyCredential])

  // Load runs when Runs tab is open or script changes
  useEffect(() => {
    if (!api || !selectedScriptId || activeTab !== 'runs' || hasLegacyCredential) return
    const controller = new AbortController()
    setRunsLoading(true)
    setRunsError(null)
    void api.scriptRuns(selectedScriptId, { limit: 50 }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setRuns(res.runs)
        setSelectedRunId((current) => {
          if (current && res.runs.some((r) => r.id === current)) return current
          return res.runs[0]?.id ?? null
        })
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setRunsError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunsLoading(false)
      })
    return () => controller.abort()
  }, [api, selectedScriptId, activeTab, hasLegacyCredential, runsRevision])

  const machineOptions = useMemo(() => buildMachineOptions(machines), [machines])

  const failureSourceOptions = useMemo<ChoiceOption<string>[]>(() => {
    const relevant = eventSources.filter((source) =>
      source.kind === 'custom' && !source.channelId &&
      source.scope === sourceScope && source.projectId === sourceProjectId &&
      (sourceScope !== 'personal' || Boolean(currentUserId && source.ownerId === currentUserId)),
    )
    const options: ChoiceOption<string>[] = [
      { value: NO_FAILURE_SOURCE, label: '不通知（默认）' },
      ...relevant.map((source) => ({ value: source.id, label: source.name, description: source.description })),
    ]
    const currentId = draft?.onFailureSourceId
    if (currentId && currentId !== NO_FAILURE_SOURCE && !options.some((opt) => opt.value === currentId)) {
      options.push({ value: currentId, label: '已绑定事件源不可用', disabled: true })
    }
    return options
  }, [eventSources, sourceScope, sourceProjectId, currentUserId, draft?.onFailureSourceId])

  const applySelection = useCallback((next: ScriptsSelection) => {
    setSelection(next)
    setDrawer(false)
    setPendingSelection(null)
    setRuns([])
    setSelectedRunId(null)
    setActiveTab('editor')
  }, [])

  function requestSelection(next: ScriptsSelection) {
    const sameTarget =
      selection.kind === next.kind &&
      (selection.kind === 'project' ? selection.projectId : undefined) === (next.kind === 'project' ? next.projectId : undefined) &&
      selection.scriptId === next.scriptId
    if (sameTarget) {
      setDrawer(false)
      return
    }
    if (dirty) {
      setPendingSelection(next)
      return
    }
    applySelection(next)
  }

  function upsertSummaryInLists(updated: ScriptSummary) {
    if (updated.scope === 'personal') {
      setPersonalScripts((prev) => [updated, ...prev.filter((item) => item.id !== updated.id)])
    } else if (updated.projectId) {
      const pid = updated.projectId
      setProjectScriptsByProject((prev) => ({
        ...prev,
        [pid]: [updated, ...(prev[pid] ?? []).filter((item) => item.id !== updated.id)],
      }))
    }
  }

  function removeSummaryFromLists(scriptId: string) {
    setPersonalScripts((prev) => prev.filter((item) => item.id !== scriptId))
    setProjectScriptsByProject((prev) => {
      const next: Record<string, ScriptSummary[]> = {}
      for (const [pid, list] of Object.entries(prev)) {
        next[pid] = list.filter((item) => item.id !== scriptId)
      }
      return next
    })
  }

  async function handleSave() {
    if (!api || !detail || !draft || !permissions.canEdit || saving) return
    const trimmedName = draft.name.trim()
    if (!trimmedName) {
      setDetailError('请填写脚本名称。')
      return
    }
    const trimmedTimeout = draft.timeoutSeconds.trim()
    const timeoutNum = trimmedTimeout ? Number(trimmedTimeout) : Number.NaN
    if (!isValidScriptTimeoutSeconds(timeoutNum)) {
      setDetailError(`超时时间须为 ${SCRIPT_TIMEOUT_MIN_SECONDS} 至 ${SCRIPT_TIMEOUT_MAX_SECONDS} 之间的整数秒。`)
      return
    }
    if (draft.cronEnabled && !draft.cronExpr.trim()) {
      setDetailError('启用定时计划时请填写 Cron 表达式。')
      return
    }

    const envInputs: ScriptEnvVarInput[] = []
    const seenKeys = new Set<string>()
    for (const row of draft.envVars) {
      const key = row.key.trim()
      if (!key) continue
      if (!validEnvKey(key)) {
        setDetailError(`环境变量名「${key}」格式无效，仅允许字母、数字和下划线且不能以数字开头。`)
        return
      }
      if (seenKeys.has(key)) {
        setDetailError(`环境变量「${key}」重复。`)
        return
      }
      seenKeys.add(key)
      if (row.isSecret && row.hadSavedSecret && !row.valueEdited) {
        envInputs.push({ name: key, isSecret: true })
      } else {
        envInputs.push({ name: key, value: row.value, isSecret: row.isSecret })
      }
    }

    const milestoneInputs: ScriptMilestoneDef[] = []
    const seenMilestones = new Set<string>()
    for (const row of draft.milestones) {
      const id = row.id.trim()
      const label = row.label.trim()
      if (!id && !label) continue
      if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        setDetailError(`步骤标识「${id || '(空)'}」格式无效，仅允许字母、数字、下划线和连字符。`)
        return
      }
      if (!label) {
        setDetailError(`请为步骤「${id}」填写名称。`)
        return
      }
      if (seenMilestones.has(id)) {
        setDetailError(`步骤标识「${id}」重复。`)
        return
      }
      seenMilestones.add(id)
      milestoneInputs.push({ id, label })
    }

    let resolvedCaseMetrics = draft.casePurpose ? draft.caseMetrics : []
    if (draft.casePurpose) {
      const parsed = parsePendingCaseMetrics(draft.caseMetrics, caseMetricsInput)
      if (parsed.error) {
        setCaseMetricsError(parsed.error)
        return
      }
      resolvedCaseMetrics = parsed.metrics
      setCaseMetricsError(null)
    }
    setSaving(true)
    setDetailError(null)
    try {
      const res = await api.updateScript(detail.id, {
        expectedVersion: detail.version,
        name: trimmedName,
        description: draft.description.trim(),
        runtime: draft.runtime,
        execMode: detail.scope === 'project' ? draft.executionMode : 'inline',
        repoBranch: detail.scope === 'project' && draft.executionMode === 'repo' ? draft.branch.trim() : '',
        machineId: draft.machineId === AUTO_SCRIPT_MACHINE ? '' : draft.machineId,
        concurrencyPolicy: draft.concurrencyPolicy,
        timeoutSeconds: timeoutNum,
        ...(draft.onFailureSourceId !== (detail.onFailureSourceId || NO_FAILURE_SOURCE)
          ? { onFailureSourceId: draft.onFailureSourceId === NO_FAILURE_SOURCE ? '' : draft.onFailureSourceId }
          : {}),
        casePurpose: draft.casePurpose,
        caseMetrics: draft.casePurpose ? resolvedCaseMetrics : [],
        cronEnabled: draft.cronEnabled,
        cronExpr: draft.cronEnabled ? draft.cronExpr.trim() : '',
        cronTz: draft.cronTz || 'Asia/Shanghai',
        code: draft.code,
        envVars: envInputs,
        milestones: milestoneInputs,
      })
      setDetail(res.script)
      const nextDraft = draftFromDetail(res.script)
      setDraft(nextDraft)
      setBaselineHash(serializeDraftForDirty(nextDraft))
      setCaseMetricsInput('')
      setCaseMetricsError(null)
      upsertSummaryInLists(res.script)
      toast.success('已保存脚本配置')
    } catch (caught) {
      setDetailError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteScript() {
    if (!api || !detail || deleting) return
    setDeleting(true)
    try {
      await api.deleteScript(detail.id)
      const deletedId = detail.id
      removeSummaryFromLists(deletedId)
      setDeleteConfirmOpen(false)
      setDetail(null)
      setDraft(null)
      setBaselineHash('')
      setSelection((prev) =>
        prev.kind === 'project'
          ? { kind: 'project', ...(prev.projectId ? { projectId: prev.projectId } : {}) }
          : { kind: 'personal' },
      )
      toast.success(`已删除脚本「${detail.name}」`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeleting(false)
    }
  }

  function handleRunStarted(run: ScriptRun) {
    setRunModalOpen(false)
    setRuns((prev) => [run, ...prev.filter((item) => item.id !== run.id)])
    setSelectedRunId(run.id)
    setActiveTab('runs')
    if (detail) {
      upsertSummaryInLists({ ...detail, lastRunStatus: run.status, lastRunAt: run.createdAt })
    }
    toast.success('已触发脚本运行')
  }

  function handleRunUpdated(updated: ScriptRun) {
    setRuns((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
    if (detail && updated.scriptId === detail.id) {
      upsertSummaryInLists({ ...detail, lastRunStatus: updated.status, lastRunAt: updated.createdAt || detail.lastRunAt })
    }
  }

  // Filtering nav tree
  const query = filter.trim().toLocaleLowerCase()
  const hasQuery = query.length > 0
  const personalMatches = hasQuery && '个人脚本'.includes(query)
  const filteredPersonal = hasQuery && !personalMatches
    ? personalScripts.filter((s) => s.name.toLocaleLowerCase().includes(query))
    : personalScripts
  const showPersonal = !hasQuery || personalMatches || filteredPersonal.length > 0

  const projectsGroupMatches = hasQuery && '项目脚本'.includes(query)
  const filteredProjectEntries = projects
    .map((project) => {
      const list = projectScriptsByProject[project.id] ?? []
      const projMatches = !hasQuery || projectsGroupMatches || project.name.toLocaleLowerCase().includes(query)
      const matchedScripts = projMatches ? list : list.filter((s) => s.name.toLocaleLowerCase().includes(query))
      return { project, scripts: matchedScripts, visible: projMatches || matchedScripts.length > 0 }
    })
    .filter((entry) => entry.visible)
  const showProjectsGroup = !hasQuery || projectsGroupMatches || filteredProjectEntries.length > 0
  const hasVisible = showPersonal || showProjectsGroup

  const selectedProject = selection.kind === 'project' && selection.projectId
    ? projects.find((project) => project.id === selection.projectId)
    : undefined
  const headingTitle = selection.kind === 'personal'
    ? '个人脚本'
    : selectedProject
      ? `项目脚本 · ${selectedProject.name}`
      : '项目脚本'

  const scopeScripts = selection.kind === 'personal'
    ? personalScripts
    : selection.projectId
      ? (projectScriptsByProject[selection.projectId] ?? [])
      : Object.values(projectScriptsByProject).flat()

  const writableProjectForScope = selection.kind === 'project'
    ? (selectedProject && ['owner', 'admin', 'editor'].includes(selectedProject.myRole)
        ? selectedProject
        : !selectedProject
          ? projects.find((p) => ['owner', 'admin', 'editor'].includes(p.myRole))
          : undefined)
    : undefined
  const canCreateInScope = Boolean(api) && (selection.kind === 'personal' || Boolean(writableProjectForScope))

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null

  const collapsedRail = (
    <>
      <button
        type="button"
        className="rail-collapsed-icon"
        aria-label="展开并搜索脚本"
        onClick={() => {
          pendingSearchFocusRef.current = true
          setRailCollapsed(false)
        }}
      >
        <Search size={16} aria-hidden="true" />
      </button>
      <div className="rail-collapsed-divider" aria-hidden="true" />
      <button
        type="button"
        className={`rail-collapsed-icon${selection.kind === 'personal' ? ' resource-selected' : ''}`}
        aria-label="个人脚本"
        aria-current={selection.kind === 'personal' ? 'page' : undefined}
        onClick={() => requestSelection({ kind: 'personal' })}
      >
        <FileCode2 size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`rail-collapsed-icon${selection.kind === 'project' ? ' resource-selected' : ''}`}
        aria-label="项目脚本"
        aria-current={selection.kind === 'project' ? 'page' : undefined}
        onClick={() => requestSelection({ kind: 'project', ...(projects[0] ? { projectId: projects[0].id } : {}) })}
      >
        <FolderKanban size={16} aria-hidden="true" />
      </button>
    </>
  )

  const context = (mobile = false) => (
    <SectionRail
      ariaLabel="脚本导航"
      mobile={mobile}
      collapsed={mobile ? false : railCollapsed}
      onToggleCollapse={mobile ? undefined : () => setRailCollapsed((current) => !current)}
      collapseLabel={{ expand: '展开脚本导航', collapse: '收起脚本导航' }}
      className="scripts-context"
      header={
        <>
          <h2 className="sr-only">脚本</h2>
          <RailSearch
            ariaLabel="搜索脚本分类"
            placeholder="搜索脚本…"
            clearLabel="清空脚本搜索"
            value={filter}
            onChange={setFilter}
            inputRef={mobile ? undefined : searchInputRef}
          />
        </>
      }
      collapsedContent={collapsedRail}
    >
      <NavTree label="脚本导航">
        {showPersonal ? (
          <NavTreeItem
            nodeKey="scripts:personal"
            emphasis="root"
            label="个人脚本"
            icon={<FileCode2 size={15} aria-hidden="true" />}
            expandable={filteredPersonal.length > 0}
            expanded={hasQuery || personalOpen}
            expandToggleDisabled={hasQuery}
            onToggle={() => setPersonalOpen((open) => !open)}
            selected={selection.kind === 'personal' && !selection.scriptId}
            actions={
              api ? (
                <UIButton
                  variant="ghost"
                  size="icon-sm"
                  className="icon-button"
                  aria-label="新建个人脚本"
                  onClick={() => {
                    setDrawer(false)
                    setCreateTarget({ scope: 'personal', label: '个人脚本' })
                  }}
                >
                  <Plus size={13} />
                </UIButton>
              ) : undefined
            }
            onSelect={() => requestSelection({ kind: 'personal' })}
          >
            {filteredPersonal.map((script) => (
              <NavTreeItem
                key={script.id}
                nodeKey={`script:${script.id}`}
                label={script.name}
                icon={<Terminal size={13} aria-hidden="true" />}
                selected={selection.scriptId === script.id}
                meta={
                  script.casePurpose || script.lastRunStatus ? (
                    <span className="scripts-nav-meta">
                      {script.casePurpose ? (
                        <span className="scripts-nav-purpose-tag">
                          {scriptCasePurposeCompactLabels[script.casePurpose]}
                        </span>
                      ) : null}
                      {script.lastRunStatus ? (
                        <span className={`script-nav-dot script-nav-dot-${script.lastRunStatus}`} aria-hidden="true" />
                      ) : null}
                    </span>
                  ) : undefined
                }
                onSelect={() => requestSelection({ kind: 'personal', scriptId: script.id })}
              />
            ))}
          </NavTreeItem>
        ) : null}

        {showProjectsGroup ? (
          <NavTreeItem
            nodeKey="scripts:projects"
            emphasis="root"
            label="项目脚本"
            icon={<FolderKanban size={15} aria-hidden="true" />}
            selected={selection.kind === 'project' && !selection.projectId && !selection.scriptId}
            expandable={filteredProjectEntries.length > 0}
            expanded={hasQuery || projectsOpen}
            expandToggleDisabled={hasQuery}
            onToggle={() => setProjectsOpen((open) => !open)}
            onSelect={() => {
              if (filteredProjectEntries.length > 0) setProjectsOpen(true)
              requestSelection({ kind: 'project' })
            }}
          >
            {filteredProjectEntries.map(({ project, scripts: projScripts }) => {
              const canCreateProj = Boolean(api) && ['owner', 'admin', 'editor'].includes(project.myRole)
              const expanded = openProjectNodes[project.id] ?? true
              return (
                <NavTreeItem
                  key={project.id}
                  nodeKey={`scripts:project:${project.id}`}
                  label={project.name}
                  icon={<Terminal size={14} aria-hidden="true" />}
                  expandable={projScripts.length > 0}
                  expanded={hasQuery || expanded}
                  expandToggleDisabled={hasQuery}
                  onToggle={() => setOpenProjectNodes((prev) => ({ ...prev, [project.id]: !expanded }))}
                  selected={selection.kind === 'project' && selection.projectId === project.id && !selection.scriptId}
                  actions={
                    canCreateProj ? (
                      <UIButton
                        variant="ghost"
                        size="icon-sm"
                        className="icon-button"
                        aria-label={`在项目 ${project.name} 新建脚本`}
                        onClick={() => {
                          setDrawer(false)
                          setCreateTarget({ scope: 'project', projectId: project.id, label: project.name })
                        }}
                      >
                        <Plus size={13} />
                      </UIButton>
                    ) : undefined
                  }
                  onSelect={() => requestSelection({ kind: 'project', projectId: project.id })}
                >
                  {projScripts.map((script) => (
                    <NavTreeItem
                      key={script.id}
                      nodeKey={`script:${script.id}`}
                      label={script.name}
                      icon={<FileCode2 size={13} aria-hidden="true" />}
                      selected={selection.scriptId === script.id}
                      meta={
                        script.casePurpose || script.lastRunStatus ? (
                          <span className="scripts-nav-meta">
                            {script.casePurpose ? (
                              <span className="scripts-nav-purpose-tag">
                                {scriptCasePurposeCompactLabels[script.casePurpose]}
                              </span>
                            ) : null}
                            {script.lastRunStatus ? (
                              <span className={`script-nav-dot script-nav-dot-${script.lastRunStatus}`} aria-hidden="true" />
                            ) : null}
                          </span>
                        ) : undefined
                      }
                      onSelect={() => requestSelection({ kind: 'project', projectId: project.id, scriptId: script.id })}
                    />
                  ))}
                </NavTreeItem>
              )
            })}
          </NavTreeItem>
        ) : null}
      </NavTree>
      {!hasVisible ? <p className="rail-hint">没有匹配的脚本分类</p> : null}
    </SectionRail>
  )

  if (hasLegacyCredential) {
    return (
      <main className="module-main scripts-main" aria-label="脚本">
        <div className="module-empty">
          <FileCode2 size={30} strokeWidth={1.4} aria-hidden="true" />
          <h2>脚本属于你的账户</h2>
          <p>请在账户页面使用邮箱登录后访问个人与项目脚本。</p>
        </div>
      </main>
    )
  }

  return (
    <>
      {context()}
      <main className="module-main scripts-main" aria-label="脚本">
        {selectedScriptId && api ? (
          <>
            <header className="scripts-header">
              <div className="scripts-header-left">
                <UIButton
                  variant="ghost"
                  size="icon-sm"
                  className="module-context-toggle"
                  aria-label="打开脚本导航"
                  onClick={() => setDrawer(true)}
                >
                  <Menu size={16} />
                </UIButton>
                <div className="scripts-header-heading">
                  <h1 title={detail?.name ?? '加载脚本…'}>{detail?.name ?? '加载脚本…'}</h1>
                  {detail ? (
                    <>
                      <Badge variant="secondary">{scriptRuntimeLabels[detail.runtime]}</Badge>
                      <Badge variant="secondary">
                        {detail.executionMode === 'repo' ? '仓库内运行' : '独立运行'}
                      </Badge>
                      {detail.cronEnabled && detail.cronExpr ? (
                        <Badge variant="outline" className="font-mono">
                          <Clock size={11} aria-hidden="true" />
                          {detail.cronExpr}
                        </Badge>
                      ) : null}
                      {detail.casePurpose ? (
                        <Tooltip
                          content={
                            detail.caseMetrics && detail.caseMetrics.length > 0
                              ? `已开放给自动化（${scriptCasePurposeLabels[detail.casePurpose]}）· 可信指标：${detail.caseMetrics.join(', ')}`
                              : `已开放给自动化（${scriptCasePurposeLabels[detail.casePurpose]}）`
                          }
                        >
                          <Badge variant="outline">
                            <Workflow size={11} aria-hidden="true" />
                            {scriptCasePurposeShortLabels[detail.casePurpose]}
                          </Badge>
                        </Tooltip>
                      ) : null}
                      {!permissions.canEdit ? (
                        <Badge variant="secondary" className="rounded-full">
                          <Lock size={11} aria-hidden="true" />
                          只读
                        </Badge>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>

              <div className="scripts-header-actions">
                <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'editor' | 'runs')}>
                  <TabsList size="sm" aria-label="脚本视图切换">
                    <TabsTrigger value="editor" id={`${tabId}-editor`}>
                      <Code2 size={13} aria-hidden="true" />
                      <span>配置与代码</span>
                    </TabsTrigger>
                    <TabsTrigger value="runs" id={`${tabId}-runs`}>
                      <History size={13} aria-hidden="true" />
                      <span>运行记录</span>
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                <Separator orientation="vertical" className="h-4 mx-0.5" />
                {detail && permissions.canRun ? (
                  <UIButton variant="outline" size="sm" disabled={saving} onClick={() => setRunModalOpen(true)}>
                    <Play size={13} />运行
                  </UIButton>
                ) : null}
                {detail && permissions.canEdit ? (
                  <>
                    <UIButton variant="default" size="sm" disabled={saving || !dirty} onClick={() => void handleSave()}>
                      <Save size={13} />{saving ? '保存中…' : '保存'}
                    </UIButton>
                    <Tooltip content="删除脚本">
                      <UIButton
                        variant="ghost"
                        size="icon-sm"
                        className="hover:text-destructive"
                        aria-label="删除脚本"
                        disabled={saving || deleting}
                        onClick={() => setDeleteConfirmOpen(true)}
                      >
                        <Trash2 size={14} />
                      </UIButton>
                    </Tooltip>
                  </>
                ) : null}
              </div>
            </header>

            {activeTab === 'runs' && detail ? (
              <div
                className="scripts-runs-stage"
                role="tabpanel"
                id={`${tabId}-panel`}
                aria-labelledby={`${tabId}-runs`}
              >
                <aside className="scripts-runs-sidebar" aria-label="运行记录列表区域">
                  <div className="scripts-runs-sidebar-head">
                    <h2>运行记录</h2>
                    <div className="flex items-center gap-1">
                      <Tooltip content="刷新记录">
                        <UIButton
                          variant="ghost"
                          size="icon-sm"
                          aria-label="刷新记录"
                          disabled={runsLoading}
                          onClick={() => setRunsRevision((n) => n + 1)}
                        >
                          <RefreshCw size={13} className={runsLoading ? 'is-spinning' : undefined} />
                        </UIButton>
                      </Tooltip>
                    </div>
                  </div>

                  {runsError ? (
                    <div className="p-3">
                      <Notice tone="error">{runsError}</Notice>
                    </div>
                  ) : null}

                  {runsLoading && runs.length === 0 ? (
                    <div className="flex flex-col gap-2 p-3" role="status" aria-label="正在加载运行记录">
                      <Skeleton className="h-14 w-full rounded-lg" />
                      <Skeleton className="h-14 w-full rounded-lg" />
                      <Skeleton className="h-14 w-full rounded-lg" />
                    </div>
                  ) : runs.length === 0 ? (
                    <div className="p-4 text-xs leading-relaxed text-muted-foreground">
                      还没有运行记录，点击右上角「运行」试一下。
                    </div>
                  ) : (
                    <div className="scripts-runs-list" role="listbox" aria-label="运行记录列表">
                      {runs.map((run) => {
                        const selected = selectedRun?.id === run.id
                        return (
                          <button
                            key={run.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={`scripts-run-item${selected ? ' is-selected' : ''}`}
                            onClick={() => setSelectedRunId(run.id)}
                          >
                            <div className="scripts-run-item-top">
                              <ScriptStatusBadge status={run.status} />
                              <Badge variant="secondary">{scriptRunTriggerLabels[run.trigger]}</Badge>
                            </div>
                            <div className="scripts-run-item-meta">
                              {run.machineName || run.machineId ? (
                                <span>
                                  <Monitor size={11} aria-hidden="true" /> {run.machineName || run.machineId}
                                </span>
                              ) : null}
                              {run.commitSha ? (
                                <span className="font-mono">
                                  <GitCommitHorizontal size={11} aria-hidden="true" /> {run.commitSha.slice(0, 7)}
                                </span>
                              ) : run.branch ? (
                                <span>
                                  <GitBranch size={11} aria-hidden="true" /> {run.branch}
                                </span>
                              ) : null}
                              <span className="tabular-nums">{formatRunDuration(run)}</span>
                              {run.createdAt ? <span>{time(run.createdAt)}</span> : null}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </aside>

                <div className="scripts-runs-console-pane">
                  {selectedRun ? (
                    <ScriptRunLogViewer
                      api={api}
                      run={selectedRun}
                      active={active && activeTab === 'runs'}
                      canCancel={permissions.canRun}
                      onRunUpdated={handleRunUpdated}
                      onOpenInSplitPane={onOpenRunInWorkspace}
                    />
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-muted-foreground">
                      <Terminal size={24} strokeWidth={1.5} aria-hidden="true" />
                      <p className="m-0 text-sm font-medium text-foreground">
                        {runs.length > 0 ? '点左侧一条记录查看日志' : '还没有运行日志'}
                      </p>
                      <p className="m-0 text-xs">每次运行的进度、输出内容和退出码都会保存在这里。</p>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div
                className="scripts-detail-scroll"
                role="tabpanel"
                id={`${tabId}-panel`}
                aria-labelledby={`${tabId}-editor`}
              >
                <div className="scripts-detail-inner">
                  {detailError ? <Notice tone="error">{detailError}</Notice> : null}

                  {detailLoading && !detail ? (
                    <div className="flex flex-col gap-4 py-2" role="status" aria-label="正在加载脚本详情">
                      <Skeleton className="h-6 w-48" />
                      <div className="scripts-form-grid">
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                      <Skeleton className="h-56 w-full" />
                    </div>
                  ) : detail && draft ? (
                    <>
                      <section className="scripts-section" aria-label="基本设置">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title">基本设置</h2>
                          <Badge variant="secondary" className="font-mono">v{detail.version}</Badge>
                        </div>

                        <div className="scripts-panel">
                        <div className="scripts-form-grid">
                          <FormField label="名称" htmlFor={`${formId}-name`} required>
                            <Input
                              id={`${formId}-name`}
                              value={draft.name}
                              disabled={!permissions.canEdit || saving}
                              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                            />
                          </FormField>

                          <FormField label="运行语言">
                            <SelectControl
                              label="运行语言"
                              value={draft.runtime}
                              options={runtimeOptions}
                              disabled={!permissions.canEdit || saving}
                              onChange={(runtime) => setDraft({ ...draft, runtime })}
                            />
                          </FormField>

                          <div className="scripts-span-full">
                            <FormField label="用途说明" htmlFor={`${formId}-desc`}>
                              <Input
                                id={`${formId}-desc`}
                                placeholder="写一句脚本用途（选填）"
                                value={draft.description}
                                disabled={!permissions.canEdit || saving}
                                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                              />
                            </FormField>
                          </div>

                          <FormField label="运行方式">
                            <SelectControl
                              label="运行方式"
                              value={draft.executionMode}
                              options={detail.scope === 'project' ? executionModeOptions : executionModeOptions.filter((o) => o.value === 'inline')}
                              disabled={!permissions.canEdit || saving}
                              onChange={(executionMode) => setDraft({ ...draft, executionMode })}
                            />
                          </FormField>

                          <FormField label="运行设备">
                            <SelectControl
                              label="运行设备"
                              value={draft.machineId}
                              options={machineOptions}
                              disabled={!permissions.canEdit || saving}
                              onChange={(machineId) => setDraft({ ...draft, machineId })}
                            />
                          </FormField>

                          <FormField label="重复触发时">
                            <SelectControl
                              label="重复触发时"
                              value={draft.concurrencyPolicy}
                              options={concurrencyOptions}
                              disabled={!permissions.canEdit || saving}
                              onChange={(concurrencyPolicy) => setDraft({ ...draft, concurrencyPolicy })}
                            />
                          </FormField>

                          <FormField label="超时限制（秒）" htmlFor={`${formId}-timeout`}>
                            <Input
                              id={`${formId}-timeout`}
                              type="number"
                              className="font-mono"
                              min={SCRIPT_TIMEOUT_MIN_SECONDS}
                              max={SCRIPT_TIMEOUT_MAX_SECONDS}
                              value={draft.timeoutSeconds}
                              disabled={!permissions.canEdit || saving}
                              onChange={(event) => setDraft({ ...draft, timeoutSeconds: event.target.value })}
                            />
                          </FormField>

                          {detail.scope === 'project' && draft.executionMode === 'repo' ? (
                            <FormField label="默认分支（选填）" htmlFor={`${formId}-branch`}>
                              <Input
                                id={`${formId}-branch`}
                                placeholder="留空则使用仓库默认分支"
                                value={draft.branch}
                                disabled={!permissions.canEdit || saving}
                                onChange={(event) => setDraft({ ...draft, branch: event.target.value })}
                              />
                            </FormField>
                          ) : null}

                          <div className={detail.scope === 'project' && draft.executionMode === 'repo' ? undefined : 'scripts-span-full'}>
                            <FormField label="失败时通知" error={sourceError} hint="可选同一空间的自定义事件源。也可以在消息路由中直接订阅托管脚本。">
                              <SelectControl
                                label="失败时通知"
                                value={draft.onFailureSourceId}
                                options={failureSourceOptions}
                                disabled={!permissions.canEdit || saving}
                                onChange={(onFailureSourceId) => setDraft({ ...draft, onFailureSourceId })}
                              />
                            </FormField>
                          </div>
                        </div>
                        </div>
                      </section>

                      <section className="scripts-section" aria-label="运行与触发">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title">运行与触发</h2>
                        </div>
                        <div className="scripts-grouped-panel">
                      <section className="scripts-grouped-section" aria-label="定时运行">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title">
                            <Clock size={14} aria-hidden="true" />
                            <span>定时运行</span>
                          </h2>
                          <div className="inline-flex items-center gap-2">
                            <Switch
                              id={`${formId}-cron-switch`}
                              checked={draft.cronEnabled}
                              disabled={!permissions.canEdit || saving}
                              onCheckedChange={(checked) => setDraft({ ...draft, cronEnabled: checked })}
                            />
                            <label
                              htmlFor={`${formId}-cron-switch`}
                              className="cursor-pointer select-none text-xs font-medium text-foreground"
                            >
                              开启定时
                            </label>
                          </div>
                        </div>

                        {draft.cronEnabled ? (
                          <>
                            <div className="scripts-form-grid">
                              <FormField label="执行周期（Cron）" htmlFor={`${formId}-cron`} required>
                                <Input
                                  id={`${formId}-cron`}
                                  className="font-mono"
                                  placeholder="例如：0 9 * * *"
                                  value={draft.cronExpr}
                                  disabled={!permissions.canEdit || saving}
                                  onChange={(event) => setDraft({ ...draft, cronExpr: event.target.value })}
                                />
                              </FormField>
                              <FormField label="时区">
                                <SelectControl
                                  label="时区"
                                  value={draft.cronTz}
                                  options={timezoneOptions}
                                  disabled={!permissions.canEdit || saving}
                                  onChange={(cronTz) => setDraft({ ...draft, cronTz })}
                                />
                              </FormField>
                            </div>
                            <div className="scripts-cron-presets" role="group" aria-label="常用定时预设">
                              {CRON_PRESETS.map((preset) => (
                                <UIButton
                                  key={preset.expr}
                                  variant="outline"
                                  size="xs"
                                  title={`Cron: ${preset.expr}`}
                                  className="rounded-full font-normal text-muted-foreground hover:text-foreground"
                                  disabled={!permissions.canEdit || saving}
                                  onClick={() => setDraft({ ...draft, cronExpr: preset.expr })}
                                >
                                  {preset.label}
                                </UIButton>
                              ))}
                            </div>
                          </>
                        ) : null}
                      </section>

                      <section className="scripts-grouped-section" aria-label="环境变量">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title">
                            <KeyRound size={14} aria-hidden="true" />
                            <span>环境变量</span>
                          </h2>
                          {permissions.canEdit ? (
                            <UIButton
                              variant="ghost"
                              size="sm"
                              disabled={saving}
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  envVars: [
                                    ...draft.envVars,
                                    {
                                      rowKey: `env-new-${Date.now()}-${draft.envVars.length}`,
                                      key: '',
                                      value: '',
                                      isSecret: false,
                                      hadSavedSecret: false,
                                      valueEdited: true,
                                      revealed: false,
                                    },
                                  ],
                                })
                              }
                            >
                              <Plus size={13} />添加变量
                            </UIButton>
                          ) : null}
                        </div>

                        {draft.envVars.length > 0 ? (
                          <div className="scripts-env-list">
                            {draft.envVars.map((row, idx) => (
                              <div className="scripts-env-row" key={row.rowKey}>
                                <Input
                                  aria-label={`环境变量名 ${idx + 1}`}
                                  className="font-mono text-xs"
                                  placeholder="变量名，例如 API_BASE"
                                  value={row.key}
                                  disabled={!permissions.canEdit || saving}
                                  onChange={(event) => {
                                    const key = event.target.value
                                    setDraft({
                                      ...draft,
                                      envVars: draft.envVars.map((item) => (item.rowKey === row.rowKey ? { ...item, key } : item)),
                                    })
                                  }}
                                />
                                <div className="scripts-env-value-wrap">
                                  <Input
                                    aria-label={`环境变量值 ${idx + 1}`}
                                    type={row.isSecret && !row.revealed ? 'password' : 'text'}
                                    className={row.isSecret ? 'text-xs pr-8' : 'text-xs'}
                                    placeholder={row.hadSavedSecret && !row.valueEdited ? '已加密保存，留空则不修改' : '变量值'}
                                    value={row.value}
                                    disabled={!permissions.canEdit || saving}
                                    onChange={(event) => {
                                      const value = event.target.value
                                      setDraft({
                                        ...draft,
                                        envVars: draft.envVars.map((item) =>
                                          item.rowKey === row.rowKey ? { ...item, value, valueEdited: true } : item,
                                        ),
                                      })
                                    }}
                                  />
                                  {row.isSecret ? (
                                    <Tooltip content={row.revealed ? '隐藏明文' : '显示明文'}>
                                      <button
                                        type="button"
                                        className="secret-input-toggle"
                                        aria-label={row.revealed ? `隐藏变量 ${idx + 1} 明文` : `显示变量 ${idx + 1} 明文`}
                                        aria-pressed={row.revealed}
                                        onClick={() =>
                                          setDraft({
                                            ...draft,
                                            envVars: draft.envVars.map((item) =>
                                              item.rowKey === row.rowKey ? { ...item, revealed: !item.revealed } : item,
                                            ),
                                          })
                                        }
                                      >
                                        {row.revealed ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                                      </button>
                                    </Tooltip>
                                  ) : null}
                                </div>
                                <div className="inline-flex items-center gap-1.5 px-1">
                                  <Checkbox
                                    id={`${formId}-env-secret-${row.rowKey}`}
                                    checked={row.isSecret}
                                    disabled={!permissions.canEdit || saving}
                                    onCheckedChange={(checked) => {
                                      const isSecret = checked === true
                                      setDraft({
                                        ...draft,
                                        envVars: draft.envVars.map((item) =>
                                          item.rowKey === row.rowKey ? { ...item, isSecret, valueEdited: true } : item,
                                        ),
                                      })
                                    }}
                                  />
                                  <label
                                    htmlFor={`${formId}-env-secret-${row.rowKey}`}
                                    className="cursor-pointer select-none text-xs text-muted-foreground whitespace-nowrap"
                                  >
                                    加密
                                  </label>
                                </div>
                                {permissions.canEdit ? (
                                  <UIButton
                                    variant="ghost"
                                    size="icon-sm"
                                    className="hover:text-destructive"
                                    aria-label={`删除变量 ${idx + 1}`}
                                    disabled={saving}
                                    onClick={() =>
                                      setDraft({
                                        ...draft,
                                        envVars: draft.envVars.filter((item) => item.rowKey !== row.rowKey),
                                      })
                                    }
                                  >
                                    <Trash2 size={13} />
                                  </UIButton>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="muted-note">还没有添加环境变量</p>
                        )}
                      </section>

                      <section className="scripts-grouped-section" aria-label="运行步骤">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title">
                            <span>运行步骤</span>
                          </h2>
                          {permissions.canEdit ? (
                            <UIButton
                              variant="ghost"
                              size="sm"
                              disabled={saving || draft.milestones.length >= 20}
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  milestones: [
                                    ...draft.milestones,
                                    {
                                      rowKey: `ms-new-${Date.now()}-${draft.milestones.length}`,
                                      id: '',
                                      label: '',
                                    },
                                  ],
                                })
                              }
                            >
                              <Plus size={13} />添加步骤
                            </UIButton>
                          ) : null}
                        </div>

                        {draft.milestones.length > 0 ? (
                          <div className="scripts-env-list">
                            {draft.milestones.map((row, idx) => (
                              <div className="scripts-milestone-row" key={row.rowKey}>
                                <Input
                                  aria-label={`步骤标识 ${idx + 1}`}
                                  className="font-mono text-xs"
                                  placeholder="步骤标识，例如 fetch"
                                  value={row.id}
                                  disabled={!permissions.canEdit || saving}
                                  onChange={(event) => {
                                    const id = event.target.value
                                    setDraft({
                                      ...draft,
                                      milestones: draft.milestones.map((item) => (item.rowKey === row.rowKey ? { ...item, id } : item)),
                                    })
                                  }}
                                />
                                <Input
                                  aria-label={`步骤名称 ${idx + 1}`}
                                  className="text-xs"
                                  placeholder="步骤名称，例如 拉取数据"
                                  value={row.label}
                                  disabled={!permissions.canEdit || saving}
                                  onChange={(event) => {
                                    const label = event.target.value
                                    setDraft({
                                      ...draft,
                                      milestones: draft.milestones.map((item) => (item.rowKey === row.rowKey ? { ...item, label } : item)),
                                    })
                                  }}
                                />
                                {permissions.canEdit ? (
                                  <UIButton
                                    variant="ghost"
                                    size="icon-sm"
                                    className="hover:text-destructive"
                                    aria-label={`删除步骤 ${idx + 1}`}
                                    disabled={saving}
                                    onClick={() =>
                                      setDraft({
                                        ...draft,
                                        milestones: draft.milestones.filter((item) => item.rowKey !== row.rowKey),
                                      })
                                    }
                                  >
                                    <Trash2 size={13} />
                                  </UIButton>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="muted-note">暂未预设步骤（运行中也可以动态上报进度）</p>
                        )}
                      </section>

                      <section className="scripts-grouped-section" aria-label="自动化（Case）配置">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title">
                            <Workflow size={14} aria-hidden="true" />
                            <span>自动化（Case）配置</span>
                          </h2>
                          {draft.casePurpose ? (
                            <Badge variant="outline">{scriptCasePurposeShortLabels[draft.casePurpose]}</Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">未开放给自动化协议</span>
                          )}
                        </div>
                        <div className="grid gap-3">
                          <FormField label="自动化用途">
                            <SelectControl
                              label="自动化用途"
                              value={toCasePurposeSelectValue(draft.casePurpose)}
                              options={casePurposeOptions}
                              disabled={!permissions.canEdit || saving}
                              onChange={(next) => {
                                const casePurpose = fromCasePurposeSelectValue(next)
                                setDraft({ ...draft, casePurpose })
                                if (!casePurpose) setCaseMetricsError(null)
                              }}
                            />
                          </FormField>
                          {draft.casePurpose ? (
                            <CaseMetricsEditor
                              id={`${formId}-case-metrics`}
                              metrics={draft.caseMetrics}
                              inputValue={caseMetricsInput}
                              disabled={!permissions.canEdit || saving}
                              error={caseMetricsError}
                              onInputChange={setCaseMetricsInput}
                              onChange={(caseMetrics) => setDraft({ ...draft, caseMetrics })}
                              onErrorChange={setCaseMetricsError}
                            />
                          ) : null}
                        </div>
                      </section>
                        </div>
                      </section>

                      <section className="scripts-section scripts-code-editor" aria-label="代码">
                        <div className="scripts-section-head">
                          <h2 className="scripts-section-title" id={`${formId}-code-label`}>代码</h2>
                          <Badge variant="secondary">{scriptRuntimeLabels[draft.runtime]}</Badge>
                        </div>
                        <div className="scripts-panel">
                        <ContentEditor
                          format="text"
                          aria-label="脚本代码"
                          aria-labelledby={`${formId}-code-label`}
                          value={draft.code}
                          readOnly={!permissions.canEdit}
                          disabled={saving}
                          resourceKey={`script:${detail.id}:${detail.version}`}
                          onSave={() => { if (dirty && permissions.canEdit && !saving) void handleSave() }}
                          onChange={(code) => setDraft({ ...draft, code })}
                        />
                        </div>
                      </section>
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <header className="scripts-header">
              <div className="scripts-header-left">
                <UIButton
                  variant="ghost"
                  size="icon-sm"
                  className="module-context-toggle"
                  aria-label="打开脚本导航"
                  onClick={() => setDrawer(true)}
                >
                  <Menu size={16} />
                </UIButton>
                <div className="scripts-header-heading">
                  <h1>{headingTitle}</h1>
                </div>
              </div>
              {canCreateInScope ? (
                <div className="scripts-header-actions">
                  <UIButton
                    variant="default"
                    size="sm"
                    onClick={() => {
                      if (selection.kind === 'personal') {
                        setCreateTarget({ scope: 'personal', label: '个人脚本' })
                      } else if (writableProjectForScope) {
                        setCreateTarget({ scope: 'project', projectId: writableProjectForScope.id, label: writableProjectForScope.name })
                      }
                    }}
                  >
                    <Plus size={14} />新建脚本
                  </UIButton>
                </div>
              ) : null}
            </header>

            <div className="scripts-body">
              <div className="scripts-empty-card">
                <span className="scripts-empty-icon" aria-hidden="true">
                  <FileCode2 size={24} strokeWidth={1.5} />
                </span>
                <h2>脚本</h2>
                <p>把常用的巡检、构建或定时任务写成脚本，随时一键运行或按计划自动执行。</p>
                {scopeScripts.length > 0 ? (
                  <div className="scripts-empty-quick-list">
                    {scopeScripts.slice(0, 6).map((script) => (
                      <UIButton
                        key={script.id}
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          requestSelection(
                            script.scope === 'project'
                              ? { kind: 'project', projectId: script.projectId, scriptId: script.id }
                              : { kind: 'personal', scriptId: script.id },
                          )
                        }
                      >
                        <Terminal size={13} />
                        {script.name}
                        {script.lastRunStatus && isScriptRunActive(script.lastRunStatus) ? ' (运行中)' : ''}
                      </UIButton>
                    ))}
                  </div>
                ) : null}
                {canCreateInScope ? (
                  <UIButton
                    variant="default"
                    size="sm"
                    onClick={() => {
                      if (selection.kind === 'personal') {
                        setCreateTarget({ scope: 'personal', label: '个人脚本' })
                      } else if (writableProjectForScope) {
                        setCreateTarget({ scope: 'project', projectId: writableProjectForScope.id, label: writableProjectForScope.name })
                      }
                    }}
                  >
                    <Plus size={14} />新建脚本
                  </UIButton>
                ) : null}
              </div>
            </div>
          </>
        )}

        {drawer && active ? (
          <Modal title="脚本导航" className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>
            {context(true)}
          </Modal>
        ) : null}

        {createTarget && api ? (
          <CreateScriptModal
            api={api}
            scope={createTarget.scope}
            projectId={createTarget.projectId}
            scopeLabel={createTarget.label}
            machineOptions={machineOptions}
            onClose={() => setCreateTarget(null)}
            onCreated={(created) => {
              upsertSummaryInLists(created)
              if (created.scope === 'personal') setPersonalOpen(true)
              else if (created.projectId) {
                setProjectsOpen(true)
                setOpenProjectNodes((prev) => ({ ...prev, [created.projectId!]: true }))
              }
              setCreateTarget(null)
              setDetail(created)
              const nextDraft = draftFromDetail(created)
              setDraft(nextDraft)
              setBaselineHash(serializeDraftForDirty(nextDraft))
              setPermissions({ canEdit: true, canRun: true })
              setSelection(
                created.scope === 'project'
                  ? { kind: 'project', projectId: created.projectId, scriptId: created.id }
                  : { kind: 'personal', scriptId: created.id },
              )
              setActiveTab('editor')
              toast.success(`脚本「${created.name}」已创建`)
            }}
          />
        ) : null}

        {runModalOpen && detail && api ? (
          <RunScriptModal
            api={api}
            script={detail}
            machineOptions={machineOptions}
            onClose={() => setRunModalOpen(false)}
            onStarted={handleRunStarted}
          />
        ) : null}

        <ConfirmDialog
          open={deleteConfirmOpen}
          title={`删除脚本「${detail?.name ?? ''}」？`}
          description="删除后该脚本及其定时计划、环境变量配置将被移除，此操作无法恢复。"
          confirmLabel="确认删除"
          busyLabel="删除中…"
          variant="danger"
          busy={deleting}
          onCancel={() => { if (!deleting) setDeleteConfirmOpen(false) }}
          onConfirm={() => void handleDeleteScript()}
        />

        <DiscardConfirmDialog
          open={Boolean(pendingSelection)}
          title="放弃未保存的脚本修改？"
          description="切换后当前尚未保存的代码或配置修改将丢失。"
          cancelLabel="继续编辑"
          confirmLabel="放弃并切换"
          onCancel={() => setPendingSelection(null)}
          onConfirm={() => { if (pendingSelection) applySelection(pendingSelection) }}
        />
      </main>
    </>
  )
}
