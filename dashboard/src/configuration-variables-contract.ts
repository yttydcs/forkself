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
  name: 'forkself-memory',
  transport: 'http',
  url: '{{platform.origin}}/api/v1/mcp/memory',
  bearerToken: '{{secret.memory_token}}',
}, null, 2)

export const BUILTIN_MEMORY_SKILL_TEMPLATE = `---
name: forkself-memory
description: Use forkself-memory MCP tools to search personal, project and library memory within the current permissions.
---

# 共享记忆（ForkSelf）

通过 \`forkself-memory\` MCP 工具按需检索与维护记忆。

## 工作流程
1. 用 \`memory_list_scopes\` 查看可访问的空间和记忆库，写入前检查 \`canWrite\`。
2. 用 \`memory_index\` 查看目录和摘要。使用 \`projectId\` 或 \`libraryId\` 指定范围，查询项目或记忆库时设 \`includeGlobal=false\`。
3. 用 \`memory_read\` 按 ID 批量读取需要的正文。
4. 用 \`memory_search\` 按关键词或标签检索记忆。
5. 用 \`memory_save\` 更新已有条目时携带 \`expectedVersion\`。遇到版本冲突时先重读最新版本再合并。

## 约束
- 优先直接调用 \`forkself-memory\` MCP 工具，无需硬编码平台地址。
- 平台会话可用 \`forkself memory scopes\` 查看本会话的实际权限。访问受限时不得换用个人令牌绕过权限检查。
- 个人空间记忆仅供个人会话读取，只有获得明确授权的个人分身能在会话中维护。项目与 Case 会话不能访问个人空间记忆。
- 项目绑定的记忆库默认只读。角色专用记忆库中的私有内容不能抄入项目记忆。`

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
