import { createContractValidators } from './shared/contract-validators'

export type ConfigurationBuiltinVariable = {
  name: string
  description: string
  defaultValue: string
}

export type ConfigurationVariable = {
  name: string
  secret: boolean
  value?: string
  machineOverrides?: Record<string, string>
  hasValue?: boolean
  overrideMachines?: string[]
}

export type ConfigurationVariablesResponse = {
  version: number
  variables: ConfigurationVariable[]
  updatedAt?: string
  builtins: ConfigurationBuiltinVariable[]
  machineOrigins: Record<string, string>
}

export type ConfigurationVariableInput = {
  name: string
  secret: boolean
  value?: string
  keepValue?: boolean
  machineOverrides?: Record<string, string>
  keepOverrideMachines?: string[]
}

export type SaveConfigurationVariablesInput = {
  expectedVersion: number
  variables: ConfigurationVariableInput[]
}

export type ConfigurationVariableReference = {
  raw: string
  namespace: 'platform' | 'var' | 'secret'
  name: string
  fullName: string
}

export const CONFIGURATION_VARIABLE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/

export const BUILTIN_PLATFORM_VARIABLES: readonly ConfigurationBuiltinVariable[] = [
  { name: 'platform.origin', description: '目标设备连接平台的根地址', defaultValue: '' },
  { name: 'platform.memoryMcpUrl', description: '平台共享记忆 MCP 地址', defaultValue: '' },
  { name: 'platform.memoryRestUrl', description: '平台共享记忆 REST 地址', defaultValue: '' },
]

export const BUILTIN_MEMORY_MCP_TEMPLATE = JSON.stringify({
  name: 'ai-builder-memory',
  transport: 'http',
  url: '{{platform.origin}}/api/v1/mcp/memory',
  bearerToken: '{{secret.memory_token}}',
}, null, 2)

export const BUILTIN_MEMORY_SKILL_TEMPLATE = `---
name: ai-builder-memory
description: Read and write shared global and project memories in AI Builder using the ai-builder-memory MCP tools.
---

# 共享记忆（AI Builder）

优先使用已接入的 \`ai-builder-memory\` MCP 工具读写全局与项目共享记忆。

## 工作流程
1. \`memory_list_scopes\`：确认可用分区（全局与当前项目）及读写权限。
2. \`memory_index\`：按 \`projectId\` 读取目录索引，先看标题与简介再决定读取哪些条目。
3. \`memory_read\`：按 ID 批量读取需要的完整正文。
4. \`memory_search\`：按关键词或标签检索记忆与命中片段。
5. \`memory_save\`：保存或更新记忆；更新已有条目时必须携带 \`expectedVersion\`。

## 约束
- 优先直接调用 \`ai-builder-memory\` MCP 工具，无需硬编码平台地址。
- 若当前环境未接入该 MCP，可通过平台 HTTP 接口 \`{{platform.origin}}/api/v1/memory\` 访问，并从环境变量 \`AIB_MEMORY_MCP_TOKEN\` 读取 \`Bearer\` 令牌（不要将令牌写入仓库或日志）。
- 写入前先检索避免重复；标题与简介保持一句话。
- 项目记忆仅项目成员可见，全局记忆仅所属账户可见；遇到版本冲突时先重读最新版本再合并。`

export function validConfigurationVariableName(name: string): boolean {
  return CONFIGURATION_VARIABLE_NAME_PATTERN.test(name)
}

export function variableSyntax(name: string, secret: boolean): string {
  return `{{${secret ? 'secret' : 'var'}.${name}}}`
}

const referencePattern = /\{\{\s*(platform|var|secret)\.([a-zA-Z0-9_.-]+)\s*\}\}/g

export function extractConfigurationVariables(content: string): ConfigurationVariableReference[] {
  if (!content.includes('{{')) return []
  const seen = new Set<string>()
  const result: ConfigurationVariableReference[] = []
  referencePattern.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = referencePattern.exec(content)) !== null) {
    if (match.index > 0 && content[match.index - 1] === '$') continue
    const namespace = match[1] as 'platform' | 'var' | 'secret'
    const name = match[2]
    const fullName = `${namespace}.${name}`
    if (seen.has(fullName)) continue
    seen.add(fullName)
    result.push({ raw: `{{${fullName}}}`, namespace, name, fullName })
  }
  return result
}

export function toSaveVariableInput(entry: ConfigurationVariable): ConfigurationVariableInput {
  if (entry.secret) {
    return {
      name: entry.name,
      secret: true,
      keepValue: Boolean(entry.hasValue),
      ...(entry.overrideMachines?.length ? { keepOverrideMachines: [...entry.overrideMachines] } : {}),
    }
  }
  return {
    name: entry.name,
    secret: false,
    value: entry.value ?? '',
    ...(entry.machineOverrides && Object.keys(entry.machineOverrides).length ? { machineOverrides: { ...entry.machineOverrides } } : {}),
  }
}

export class ConfigurationVariablesContractError extends Error {}

const { asObject: record, asString: text } = createContractValidators(
  (message) => new ConfigurationVariablesContractError(message),
)

function stringMap(value: unknown, label: string): Record<string, string> {
  if (value === undefined || value === null) return {}
  const data = record(value, label)
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(data)) {
    out[key] = text(entry, `${label}[${key}]`)
  }
  return out
}

function parseVariable(value: unknown): ConfigurationVariable {
  const data = record(value, '配置变量')
  const name = text(data.name, '变量名')
  if (!validConfigurationVariableName(name)) throw new ConfigurationVariablesContractError('配置变量名无效。')
  const secret = Boolean(data.secret)
  if (secret) {
    const overrideMachines = data.overrideMachines === undefined
      ? []
      : Array.isArray(data.overrideMachines)
        ? data.overrideMachines.map(item => text(item, '覆盖设备'))
        : (() => { throw new ConfigurationVariablesContractError('覆盖设备列表格式无效。') })()
    return {
      name,
      secret: true,
      hasValue: Boolean(data.hasValue),
      ...(overrideMachines.length ? { overrideMachines } : {}),
    }
  }
  const machineOverrides = stringMap(data.machineOverrides, '设备覆盖')
  return {
    name,
    secret: false,
    value: data.value === undefined ? '' : text(data.value, '变量值'),
    ...(Object.keys(machineOverrides).length ? { machineOverrides } : {}),
  }
}

function parseBuiltin(value: unknown): ConfigurationBuiltinVariable {
  const data = record(value, '平台内置变量')
  return {
    name: text(data.name, '内置变量名'),
    description: text(data.description, '内置变量说明'),
    defaultValue: text(data.defaultValue, '内置变量预览'),
  }
}

export function parseConfigurationVariablesResponse(value: unknown): ConfigurationVariablesResponse {
  const data = record(value, '配置变量响应')
  const version = data.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    throw new ConfigurationVariablesContractError('配置变量版本无效。')
  }
  if (!Array.isArray(data.variables)) throw new ConfigurationVariablesContractError('配置变量列表格式无效。')
  const builtins = data.builtins === undefined
    ? []
    : Array.isArray(data.builtins)
      ? data.builtins.map(parseBuiltin)
      : (() => { throw new ConfigurationVariablesContractError('内置变量列表格式无效。') })()
  return {
    version,
    variables: data.variables.map(parseVariable),
    ...(typeof data.updatedAt === 'string' ? { updatedAt: data.updatedAt } : {}),
    builtins,
    machineOrigins: stringMap(data.machineOrigins, '设备地址'),
  }
}
