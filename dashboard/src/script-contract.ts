import { createContractValidators } from './shared/contract-validators'

export const scriptScopes = ['system', 'project', 'personal'] as const
export type ScriptScope = (typeof scriptScopes)[number]

export const scriptRuntimes = ['python', 'node', 'shell'] as const
export type ScriptRuntime = (typeof scriptRuntimes)[number]

export const scriptRuntimeLabels: Record<ScriptRuntime, string> = {
  python: 'Python',
  node: 'Node.js',
  shell: 'Shell',
}

export const scriptExecutionModes = ['inline', 'repo'] as const
export type ScriptExecutionMode = (typeof scriptExecutionModes)[number]

export const scriptExecutionModeLabels: Record<ScriptExecutionMode, string> = {
  inline: '独立运行',
  repo: '在代码仓库中运行',
}

export const scriptConcurrencyPolicies = ['queue', 'cancel_previous', 'parallel'] as const
export type ScriptConcurrencyPolicy = (typeof scriptConcurrencyPolicies)[number]

export const scriptConcurrencyPolicyLabels: Record<ScriptConcurrencyPolicy, string> = {
  queue: '排队依次运行',
  cancel_previous: '停掉旧任务，只跑最新',
  parallel: '允许同时运行',
}

export const scriptCasePurposes = ['', 'read_only', 'isolated_write', 'scoped_write'] as const
export type ScriptCasePurpose = (typeof scriptCasePurposes)[number]

export const scriptCasePurposeLabels: Record<ScriptCasePurpose, string> = {
  '': '不开放给自动化',
  read_only: '只读调查与验收',
  isolated_write: '隔离工作树写入',
  scoped_write: '需人工审批写入',
}

export const scriptCasePurposeShortLabels: Record<Exclude<ScriptCasePurpose, ''>, string> = {
  read_only: '自动化 · 只读验收',
  isolated_write: '自动化 · 隔离写入',
  scoped_write: '自动化 · 审批写入',
}

export const scriptCasePurposeCompactLabels: Record<Exclude<ScriptCasePurpose, ''>, string> = {
  read_only: '只读',
  isolated_write: '隔离写',
  scoped_write: '审批写',
}

export const SCRIPT_CASE_METRIC_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/

export function isValidScriptCaseMetric(name: string): boolean {
  return SCRIPT_CASE_METRIC_PATTERN.test(name.trim())
}

export const scriptRunStatuses = [
  'queued',
  'starting',
  'running',
  'canceling',
  'succeeded',
  'failed',
  'canceled',
  'timed_out',
] as const
export type ScriptRunStatus = (typeof scriptRunStatuses)[number]

export const scriptRunStatusLabels: Record<ScriptRunStatus, string> = {
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  canceling: '取消中',
  succeeded: '成功',
  failed: '失败',
  canceled: '已取消',
  timed_out: '已超时',
}

export function isScriptRunActive(status: ScriptRunStatus): boolean {
  return status === 'queued' || status === 'starting' || status === 'running' || status === 'canceling'
}

export const scriptRunTriggers = ['manual', 'cli', 'cron', 'event', 'agent', 'api'] as const
export type ScriptRunTrigger = (typeof scriptRunTriggers)[number]

export const scriptRunTriggerLabels: Record<ScriptRunTrigger, string> = {
  manual: '手动',
  cli: 'CLI',
  cron: '定时',
  event: '事件',
  agent: 'Agent',
  api: 'API',
}

export type ScriptLogStream = 'stdout' | 'stderr' | 'system'

export const AUTO_SCRIPT_MACHINE = '__auto__'
export const SCRIPT_TIMEOUT_MIN_SECONDS = 1
export const SCRIPT_TIMEOUT_MAX_SECONDS = 86400
export const SCRIPT_TIMEOUT_DEFAULT_SECONDS = 300

export function isValidScriptTimeoutSeconds(value: number): boolean {
  return Number.isInteger(value) && value >= SCRIPT_TIMEOUT_MIN_SECONDS && value <= SCRIPT_TIMEOUT_MAX_SECONDS
}

export type ScriptEnvVar = {
  key: string
  value?: string
  isSecret: boolean
  hasValue?: boolean
}

export type ScriptEnvVarInput = {
  name: string
  value?: string
  isSecret: boolean
  hasValue?: boolean
}

export type ScriptMilestoneDef = {
  id: string
  label: string
}

export const scriptMilestoneStatuses = ['pending', 'running', 'done', 'failed', 'skipped'] as const
export type ScriptMilestoneStatus = (typeof scriptMilestoneStatuses)[number]

export type ScriptMilestoneState = {
  id: string
  label: string
  status: ScriptMilestoneStatus
  percent?: number
  detail?: string
  startedAt?: string
  finishedAt?: string
  durationMs?: number
}

export type ScriptRunProgress = {
  percent?: number
  currentStep?: string
  detail?: string
  milestones: ScriptMilestoneState[]
  updatedAt?: string
}

export type ScriptSummary = {
  id: string
  scope: ScriptScope
  projectId?: string
  ownerId: string
  name: string
  description: string
  runtime: ScriptRuntime
  executionMode: ScriptExecutionMode
  branch?: string
  machineId?: string
  concurrencyPolicy: ScriptConcurrencyPolicy
  timeoutSeconds: number
  cronEnabled: boolean
  cronExpr?: string
  cronTz?: string
  onFailureSourceId?: string
  casePurpose?: ScriptCasePurpose
  caseMetrics?: string[]
  milestones?: ScriptMilestoneDef[]
  version: number
  lastRunStatus?: ScriptRunStatus
  lastRunAt?: string
  createdAt: string
  updatedAt: string
}

export type ScriptDetail = ScriptSummary & {
  code: string
  envVars: ScriptEnvVar[]
}

export type ScriptPermissions = {
  canEdit: boolean
  canRun: boolean
}

export type ScriptDetailResponse = {
  script: ScriptDetail
  permissions: ScriptPermissions
}

export type ScriptCreateInput = {
  scope: ScriptScope
  projectId?: string
  name: string
  description?: string
  runtime: ScriptRuntime
  execMode: ScriptExecutionMode
  repoBranch?: string
  machineId?: string
  concurrencyPolicy: ScriptConcurrencyPolicy
  timeoutSeconds: number
  cronEnabled: boolean
  cronExpr?: string
  cronTz?: string
  onFailureSourceId?: string
  casePurpose?: ScriptCasePurpose
  caseMetrics?: string[]
  code: string
  envVars?: ScriptEnvVarInput[]
  milestones?: ScriptMilestoneDef[]
}

export type ScriptUpdateInput = {
  expectedVersion?: number
  name?: string
  description?: string
  runtime?: ScriptRuntime
  execMode?: ScriptExecutionMode
  repoBranch?: string
  machineId?: string
  concurrencyPolicy?: ScriptConcurrencyPolicy
  timeoutSeconds?: number
  cronEnabled?: boolean
  cronExpr?: string
  cronTz?: string
  onFailureSourceId?: string
  casePurpose?: ScriptCasePurpose
  caseMetrics?: string[]
  code?: string
  envVars?: ScriptEnvVarInput[]
  milestones?: ScriptMilestoneDef[]
}

export type ScriptRunInput = {
  input?: unknown
  branch?: string
  machineId?: string
}

export type ScriptRun = {
  id: string
  scriptId: string
  scriptName?: string
  scope?: ScriptScope
  projectId?: string
  status: ScriptRunStatus
  trigger: ScriptRunTrigger
  machineId?: string
  machineName?: string
  executionMode?: ScriptExecutionMode
  branch?: string
  commitSha?: string
  exitCode?: number
  error?: string
  input?: unknown
  progress?: ScriptRunProgress
  durationMs?: number
  startedAt?: string
  finishedAt?: string
  createdAt: string
  updatedAt?: string
}

export type ScriptLogChunk = {
  seq: number
  stream: ScriptLogStream
  text: string
  createdAt?: string
}

export type ScriptRunLogsResponse = {
  run: ScriptRun
  chunks: ScriptLogChunk[]
  nextSeq: number
}

export const SCRIPT_STARTER_CODE: Record<ScriptRuntime, string> = {
  python: `#!/usr/bin/env python3
import json
import os
import sys

def main():
    raw_input = os.environ.get("AIB_SCRIPT_INPUT", "{}")
    print("Hello from Python script!")
    print("Input:", raw_input)

if __name__ == "__main__":
    main()
`,
  node: `// Node.js hosted script
const rawInput = process.env.AIB_SCRIPT_INPUT || '{}';
console.log('Hello from Node.js script!');
console.log('Input:', rawInput);
`,
  shell: `#!/usr/bin/env bash
set -euo pipefail

echo "Hello from Shell script!"
echo "Working directory: $(pwd)"
`,
}

export const COMMON_TIMEZONES = [
  'Asia/Shanghai',
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Asia/Tokyo',
] as const

export class ScriptContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScriptContractError'
  }
}

const {
  asObject,
  asString,
  asOptionalString,
  asIdentifier,
  asNumber,
  asArray,
} = createContractValidators((message) => new ScriptContractError(message))

function normalizeStatus(value: unknown): ScriptRunStatus {
  const raw = asString(value, '运行状态').trim().toLowerCase()
  if (raw === 'cancelled') return 'canceled'
  if (raw === 'cancelling') return 'canceling'
  if (raw === 'timeout') return 'timed_out'
  if ((scriptRunStatuses as readonly string[]).includes(raw)) return raw as ScriptRunStatus
  throw new ScriptContractError(`不支持的运行状态：${raw}`)
}

function normalizeTrigger(value: unknown): ScriptRunTrigger {
  if (value === undefined || value === null || value === '') return 'manual'
  const raw = asString(value, '触发方式').trim().toLowerCase()
  if (raw === 'schedule') return 'cron'
  if ((scriptRunTriggers as readonly string[]).includes(raw)) return raw as ScriptRunTrigger
  return 'manual'
}

export function parseScriptMilestoneDefs(value: unknown): ScriptMilestoneDef[] {
  if (!Array.isArray(value)) return []
  const items: ScriptMilestoneDef[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    const label = typeof obj.label === 'string' ? obj.label.trim() : ''
    if (!id || !label || seen.has(id)) continue
    seen.add(id)
    items.push({ id, label })
  }
  return items
}

export function parseScriptRunProgress(value: unknown): ScriptRunProgress | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const obj = value as Record<string, unknown>
  const milestones: ScriptMilestoneState[] = []
  if (Array.isArray(obj.milestones)) {
    for (const entry of obj.milestones) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const item = entry as Record<string, unknown>
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id
      if (!id) continue
      const rawStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : 'pending'
      const status: ScriptMilestoneStatus = (scriptMilestoneStatuses as readonly string[]).includes(rawStatus)
        ? (rawStatus as ScriptMilestoneStatus)
        : 'pending'
      milestones.push({
        id,
        label,
        status,
        ...(typeof item.percent === 'number' && Number.isFinite(item.percent)
          ? { percent: Math.max(0, Math.min(100, Math.round(item.percent))) }
          : {}),
        ...(typeof item.detail === 'string' && item.detail.trim() ? { detail: item.detail.trim() } : {}),
        ...(typeof item.startedAt === 'string' && item.startedAt.trim() ? { startedAt: item.startedAt.trim() } : {}),
        ...(typeof item.finishedAt === 'string' && item.finishedAt.trim() ? { finishedAt: item.finishedAt.trim() } : {}),
        ...(typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
          ? { durationMs: item.durationMs }
          : {}),
      })
    }
  }
  const percent = typeof obj.percent === 'number' && Number.isFinite(obj.percent)
    ? Math.max(0, Math.min(100, Math.round(obj.percent)))
    : undefined
  const currentStep = typeof obj.currentStep === 'string' && obj.currentStep.trim() ? obj.currentStep.trim() : undefined
  const detail = typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim() : undefined
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt.trim() : undefined
  if (milestones.length === 0 && percent === undefined && !currentStep && !detail) return undefined
  return {
    ...(percent !== undefined ? { percent } : {}),
    ...(currentStep ? { currentStep } : {}),
    ...(detail ? { detail } : {}),
    milestones,
    ...(updatedAt ? { updatedAt } : {}),
  }
}

export function parseScriptEnvVar(value: unknown): ScriptEnvVar {
  const data = asObject(value, '环境变量')
  const key = asIdentifier(data.key ?? data.name, '环境变量名')
  const isSecret = Boolean(data.isSecret ?? data.secret)
  const rawVal = data.value === undefined || data.value === null ? undefined : asString(data.value, '环境变量值')
  const hasValue = data.hasValue === undefined ? Boolean(rawVal) : Boolean(data.hasValue)
  return {
    key,
    ...(rawVal !== undefined ? { value: rawVal } : {}),
    isSecret,
    hasValue,
  }
}

export function parseScriptSummary(value: unknown): ScriptSummary {
  const data = asObject(value, '脚本')
  const scopeRaw = asString(data.scope ?? 'personal', '脚本范围').trim().toLowerCase()
  if (!(scriptScopes as readonly string[]).includes(scopeRaw)) {
    throw new ScriptContractError('脚本范围不支持。')
  }
  const scope = scopeRaw as ScriptScope
  const runtimeRaw = asString(data.runtime ?? 'shell', '运行环境')
  if (!(scriptRuntimes as readonly string[]).includes(runtimeRaw)) {
    throw new ScriptContractError('脚本运行环境不支持。')
  }
  const modeRaw = asString(data.execMode ?? data.executionMode ?? 'inline', '执行模式')
  if (!(scriptExecutionModes as readonly string[]).includes(modeRaw)) {
    throw new ScriptContractError('脚本执行模式不支持。')
  }
  const policyRaw = asString(data.concurrencyPolicy ?? 'queue', '并发策略')
  if (!(scriptConcurrencyPolicies as readonly string[]).includes(policyRaw)) {
    throw new ScriptContractError('并发策略不支持。')
  }
  const rawMachineId = asOptionalString(data.machineId, '目标机器')
  const machineId = rawMachineId && rawMachineId !== AUTO_SCRIPT_MACHINE ? rawMachineId : undefined
  const lastRunStatus = data.lastRunStatus === undefined || data.lastRunStatus === null || data.lastRunStatus === ''
    ? undefined
    : normalizeStatus(data.lastRunStatus)
  const branchVal = asOptionalString(data.repoBranch ?? data.branch, '分支')
  const onFailureSourceId = asOptionalString(data.onFailureSourceId, '失败事件源')
  const casePurposeRaw = data.casePurpose === undefined || data.casePurpose === null
    ? ''
    : asString(data.casePurpose, '自动化用途').trim()
  if (!(scriptCasePurposes as readonly string[]).includes(casePurposeRaw)) {
    throw new ScriptContractError(`不支持的自动化用途：${casePurposeRaw}`)
  }
  const casePurpose = casePurposeRaw as ScriptCasePurpose
  const caseMetrics: string[] = []
  if (data.caseMetrics !== undefined && data.caseMetrics !== null) {
    const seenMetrics = new Set<string>()
    for (const item of asArray(data.caseMetrics, '可信指标白名单')) {
      const metric = asString(item, '可信指标名称').trim()
      if (!metric || seenMetrics.has(metric)) continue
      seenMetrics.add(metric)
      caseMetrics.push(metric)
    }
  }
  const milestones = parseScriptMilestoneDefs(data.milestones)

  return {
    id: asIdentifier(data.id, '脚本 ID'),
    scope,
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    name: asString(data.name, '脚本名称'),
    description: data.description === undefined || data.description === null ? '' : asString(data.description, '脚本说明'),
    runtime: runtimeRaw as ScriptRuntime,
    executionMode: modeRaw as ScriptExecutionMode,
    ...(branchVal ? { branch: branchVal } : {}),
    ...(machineId ? { machineId } : {}),
    concurrencyPolicy: policyRaw as ScriptConcurrencyPolicy,
    timeoutSeconds: data.timeoutSeconds === undefined ? SCRIPT_TIMEOUT_DEFAULT_SECONDS : asNumber(data.timeoutSeconds, '超时时间'),
    cronEnabled: Boolean(data.cronEnabled),
    ...(asOptionalString(data.cronExpr, 'Cron 表达式') ? { cronExpr: asOptionalString(data.cronExpr, 'Cron 表达式') } : {}),
    ...(asOptionalString(data.cronTz, 'Cron 时区') ? { cronTz: asOptionalString(data.cronTz, 'Cron 时区') } : {}),
    ...(onFailureSourceId ? { onFailureSourceId } : {}),
    casePurpose,
    caseMetrics,
    ...(milestones.length > 0 ? { milestones } : {}),
    version: data.version === undefined ? 1 : asNumber(data.version, '脚本版本'),
    ...(lastRunStatus ? { lastRunStatus } : {}),
    ...(asOptionalString(data.lastRunAt, '最近运行时间') ? { lastRunAt: asOptionalString(data.lastRunAt, '最近运行时间') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

export function parseScriptDetail(value: unknown): ScriptDetail {
  const data = asObject(value, '脚本详情')
  const summary = parseScriptSummary(data)
  const code = data.code === undefined || data.code === null ? '' : asString(data.code, '脚本代码')
  const envVars = data.envVars === undefined || data.envVars === null
    ? []
    : asArray(data.envVars, '环境变量列表').map(parseScriptEnvVar)
  return {
    ...summary,
    code,
    envVars,
  }
}

export function parseScriptPermissions(value: unknown): ScriptPermissions {
  if (value === undefined || value === null) return { canEdit: false, canRun: false }
  const data = asObject(value, '脚本权限')
  return {
    canEdit: Boolean(data.canEdit),
    canRun: Boolean(data.canRun),
  }
}

export function parseScriptDetailResponse(value: unknown): ScriptDetailResponse {
  const data = asObject(value, '脚本详情响应')
  return {
    script: parseScriptDetail(data.script ?? data),
    permissions: parseScriptPermissions(data.permissions),
  }
}

export function parseScriptRun(value: unknown): ScriptRun {
  const data = asObject(value, '脚本运行记录')
  const scopeRaw = asOptionalString(data.scope, '范围')?.trim().toLowerCase()
  const scope: ScriptScope | undefined =
    scopeRaw && (scriptScopes as readonly string[]).includes(scopeRaw) ? (scopeRaw as ScriptScope) : undefined
  const modeRaw = asOptionalString(data.executionMode, '执行模式')
  const executionMode = modeRaw === 'inline' || modeRaw === 'repo' ? modeRaw : undefined
  const progress = parseScriptRunProgress(data.progress)
  return {
    id: asIdentifier(data.id, '运行 ID'),
    scriptId: asIdentifier(data.scriptId, '脚本 ID'),
    ...(asOptionalString(data.scriptName, '脚本名称') ? { scriptName: asOptionalString(data.scriptName, '脚本名称') } : {}),
    ...(scope ? { scope } : {}),
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    status: normalizeStatus(data.status),
    trigger: normalizeTrigger(data.triggeredByKind ?? data.trigger ?? data.triggerType),
    ...(asOptionalString(data.machineId, '机器 ID') ? { machineId: asOptionalString(data.machineId, '机器 ID') } : {}),
    ...(asOptionalString(data.machineName, '机器名称') ? { machineName: asOptionalString(data.machineName, '机器名称') } : {}),
    ...(executionMode ? { executionMode } : {}),
    ...(asOptionalString(data.branch, '分支') ? { branch: asOptionalString(data.branch, '分支') } : {}),
    ...(asOptionalString(data.commitSha, '提交 SHA') ? { commitSha: asOptionalString(data.commitSha, '提交 SHA') } : {}),
    ...(data.exitCode === undefined || data.exitCode === null ? {} : { exitCode: asNumber(data.exitCode, '退出码') }),
    ...(asOptionalString(data.errorMessage ?? data.error, '错误信息') ? { error: asOptionalString(data.errorMessage ?? data.error, '错误信息') } : {}),
    ...(data.inputPayload === undefined && data.input === undefined ? {} : { input: data.inputPayload ?? data.input }),
    ...(progress ? { progress } : {}),
    ...(data.durationMs === undefined || data.durationMs === null ? {} : { durationMs: asNumber(data.durationMs, '耗时') }),
    ...(asOptionalString(data.startedAt, '开始时间') ? { startedAt: asOptionalString(data.startedAt, '开始时间') } : {}),
    ...(asOptionalString(data.finishedAt, '结束时间') ? { finishedAt: asOptionalString(data.finishedAt, '结束时间') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    ...(asOptionalString(data.updatedAt, '更新时间') ? { updatedAt: asOptionalString(data.updatedAt, '更新时间') } : {}),
  }
}

export function parseScriptLogChunk(value: unknown): ScriptLogChunk {
  const data = asObject(value, '日志分片')
  const streamRaw = asOptionalString(data.stream, '日志流') ?? 'stdout'
  const stream: ScriptLogStream = streamRaw === 'stderr' || streamRaw === 'system' ? streamRaw : 'stdout'
  return {
    seq: data.seq === undefined ? 0 : asNumber(data.seq, '日志序号'),
    stream,
    text: data.chunk !== undefined && data.chunk !== null
      ? asString(data.chunk, '日志内容')
      : data.text !== undefined && data.text !== null
        ? asString(data.text, '日志内容')
        : asString(data.data ?? '', '日志内容'),
    ...(asOptionalString(data.createdAt, '日志时间') ? { createdAt: asOptionalString(data.createdAt, '日志时间') } : {}),
  }
}

export function parseScriptRunLogsResponse(value: unknown): ScriptRunLogsResponse {
  const data = asObject(value, '脚本运行日志')
  const chunks = data.chunks === undefined || data.chunks === null
    ? []
    : asArray(data.chunks, '日志分片列表').map(parseScriptLogChunk)
  const fallbackNext = chunks.length > 0 ? chunks[chunks.length - 1].seq : 0
  return {
    run: parseScriptRun(data.run),
    chunks,
    nextSeq: data.nextSeq === undefined ? fallbackNext : asNumber(data.nextSeq, '下一日志序号'),
  }
}

export function formatRunDuration(run: Pick<ScriptRun, 'durationMs' | 'startedAt' | 'finishedAt'>): string {
  let ms = run.durationMs
  if (ms === undefined && run.startedAt) {
    const start = Date.parse(run.startedAt)
    const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now()
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      ms = end - start
    }
  }
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSec = ms / 1000
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`
  const mins = Math.floor(totalSec / 60)
  const secs = Math.round(totalSec % 60)
  return `${mins}m ${secs}s`
}

export function validEnvKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())
}
