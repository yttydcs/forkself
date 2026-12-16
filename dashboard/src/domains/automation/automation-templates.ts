import type { AutomationChangeSet, AutomationInventoryItem, ScopeRef } from '@/kernel-contract'
import { extractMachineAttributes, extractScriptAttributes } from '@/kernel-contract'

export type BuiltinAutomationTemplateId =
  | 'readonly-investigate'
  | 'script-inspection'
  | 'code-change-review'

export type BuiltinAutomationTemplateMeta = {
  id: BuiltinAutomationTemplateId
  title: string
  flow: string
  description: string
}

export const BUILTIN_AUTOMATION_TEMPLATES: readonly BuiltinAutomationTemplateMeta[] = [
  {
    id: 'readonly-investigate',
    title: '只读调查（Agent）',
    flow: 'agent → $succeeded',
    description: '使用机器本机账号只读排查问题并输出结论，不修改代码。',
  },
  {
    id: 'script-inspection',
    title: '脚本巡检（Exec + 规则门禁）',
    flow: 'exec → gate(rule) → $succeeded',
    description: '在指定标签机器上运行已开放自动化用途的巡检脚本，按退出码自动验收。',
  },
  {
    id: 'code-change-review',
    title: '代码修改与验收（Agent + 测试 + 人工批准）',
    flow: 'agent → exec(workspace) → 规则门禁 → 人工批准 → $succeeded',
    description: '在项目工作区修改代码并跑验收测试，核验受保护路径后由人工最终批准。',
  },
]

export type TemplateBuildContext = {
  scope: ScopeRef
  machines?: readonly AutomationInventoryItem[]
  scripts?: readonly AutomationInventoryItem[]
}

export type BuiltinTemplateResult = {
  changes: AutomationChangeSet
  hint?: string
}

function pickMachineLabel(machines: readonly AutomationInventoryItem[]): string {
  const ordered = [...machines].sort((a, b) => {
    const aOnline = extractMachineAttributes(a.attributes).online === true ? 0 : 1
    const bOnline = extractMachineAttributes(b.attributes).online === true ? 0 : 1
    return aOnline - bOnline
  })
  for (const machine of ordered) {
    const attrs = extractMachineAttributes(machine.attributes)
    if (attrs.caseLabels.length > 0) return attrs.caseLabels[0]
    if (attrs.os) return attrs.os
  }
  return 'windows'
}

function pickHarnessAndModel(machines: readonly AutomationInventoryItem[]): { harnessId: string; modelId: string } {
  const ordered = [...machines].sort((a, b) => {
    const aOnline = extractMachineAttributes(a.attributes).online === true ? 0 : 1
    const bOnline = extractMachineAttributes(b.attributes).online === true ? 0 : 1
    return aOnline - bOnline
  })
  for (const machine of ordered) {
    const attrs = extractMachineAttributes(machine.attributes)
    if (attrs.harnesses.length > 0) {
      const harnessId = attrs.harnesses[0]
      const modelId = harnessId.toLowerCase().includes('claude') ? 'claude-sonnet-4-5' : 'gpt-5'
      return { harnessId, modelId }
    }
  }
  return { harnessId: 'codex', modelId: 'gpt-5' }
}

function pickAutomationScript(
  scripts: readonly AutomationInventoryItem[],
  runOn: 'fleet' | 'workspace',
): { id: string; version: number; matched: boolean; name?: string } {
  const preferred = scripts.find((item) => {
    const { casePurpose, execMode } = extractScriptAttributes(item.attributes)
    return casePurpose === 'read_only' && (runOn !== 'fleet' || execMode !== 'repo')
  })
  if (preferred) {
    return {
      id: preferred.id,
      version: preferred.version && preferred.version > 0 ? preferred.version : 1,
      matched: true,
      name: preferred.name,
    }
  }
  return {
    id: 'REPLACE_WITH_ENABLED_SCRIPT_ID',
    version: 1,
    matched: false,
  }
}

export function buildBuiltinAutomationTemplate(
  templateId: BuiltinAutomationTemplateId,
  ctx: TemplateBuildContext,
): BuiltinTemplateResult {
  const machines = ctx.machines ?? []
  const scripts = ctx.scripts ?? []
  const scopeObj: Record<string, unknown> = ctx.scope.id
    ? { scope: ctx.scope.scope, id: ctx.scope.id }
    : { scope: ctx.scope.scope }

  if (templateId === 'readonly-investigate') {
    const label = pickMachineLabel(machines)
    const { harnessId, modelId } = pickHarnessAndModel(machines)
    return {
      changes: {
        profiles: [
          {
            schemaVersion: 1,
            id: 'readonly-investigator',
            name: '只读调查助手',
            scope: scopeObj,
            defaults: {
              systemPrompt:
                '你是一名只读调查助手。请基于已有日志、代码与上下文收集证据，输出清晰根因和建议，不得修改代码或外部状态。',
              preferences: [
                {
                  harnessId,
                  modelId,
                },
              ],
              skills: [],
              mcp: [],
              allowedScripts: [],
              capabilities: {
                messaging: 'read',
                knowledge: 'read',
                tables: 'read',
                storage: 'read',
              },
              machineLabels: [label],
              canWriteCode: false,
              canSpawnChild: false,
            },
          },
        ],
        protocols: [
          {
            schemaVersion: 1,
            id: 'readonly-investigate/v1',
            entry: 'investigate',
            autonomy: 'L0',
            maxLoops: 0,
            wakeBudgetPerHour: 6,
            judgePaths: [],
            observe: { seconds: 0, onRegression: 'fail' },
            nodes: {
              investigate: {
                kind: 'agent',
                profile: { id: 'readonly-investigator', version: 1 },
                timeoutSeconds: 600,
                next: { reported: '$succeeded', error: '$failed' },
              },
            },
          },
        ],
        routes: [],
      },
      hint: `已填入「只读调查」模板：省略 accountPoolId 将使用机器本机账号，调度标签已带入「${label}」，可按需修改。`,
    }
  }

  if (templateId === 'script-inspection') {
    const scriptRef = pickAutomationScript(scripts, 'fleet')
    return {
      changes: {
        profiles: [],
        protocols: [
          {
            schemaVersion: 1,
            id: 'script-inspection/v1',
            entry: 'inspect',
            autonomy: 'L0',
            maxLoops: 0,
            wakeBudgetPerHour: 6,
            judgePaths: [],
            observe: { seconds: 0, onRegression: 'fail' },
            nodes: {
              inspect: {
                kind: 'exec',
                script: { id: scriptRef.id, version: scriptRef.version },
                runOn: 'fleet',
                machineLabels: ['os:linux'],
                timeoutSeconds: 300,
                next: { ok: 'verify_exit', error: '$failed' },
              },
              verify_exit: {
                kind: 'gate',
                mode: 'rule',
                checks: [{ kind: 'exitCode', from: 'inspect', equals: 0 }],
                next: { pass: '$succeeded', fail: '$failed' },
              },
            },
          },
        ],
        routes: [],
      },
      hint: scriptRef.matched
        ? `已自动绑定当前空间已开放自动化的脚本「${scriptRef.name || scriptRef.id}」(v${scriptRef.version})。`
        : '当前空间缺少可在机器上运行的只读脚本，请在「脚本」页配置「独立运行」模式的只读脚本后替换 REPLACE_WITH_ENABLED_SCRIPT_ID。',
    }
  }

  const label = pickMachineLabel(machines)
  const { harnessId, modelId } = pickHarnessAndModel(machines)
  const verifyScript = pickAutomationScript(scripts, 'workspace')
  const notes: string[] = []
  if (ctx.scope.scope !== 'project') {
    notes.push('代码修改与验收协议需在「项目空间」下发布，并绑定项目工作区运行。')
  }
  if (verifyScript.matched) {
    notes.push(`已自动绑定验收脚本「${verifyScript.name || verifyScript.id}」(v${verifyScript.version})。`)
  } else {
    notes.push('请先在项目「脚本」页配置只读验收脚本，再替换占位符 REPLACE_WITH_ENABLED_SCRIPT_ID。')
  }

  return {
    changes: {
      profiles: [
        {
          schemaVersion: 1,
          id: 'code-worker',
          name: '代码修改执行岗位',
          scope: scopeObj,
          defaults: {
            systemPrompt:
              '你是一名工程实现助手。请在隔离工作树中完成任务目标，保持受保护测试路径不变，并在完成后清晰汇报改动摘要。',
            preferences: [
              {
                harnessId,
                modelId,
              },
            ],
            skills: [],
            mcp: [],
            allowedScripts: [],
            capabilities: {
              messaging: 'read',
              knowledge: 'read',
              tables: 'read',
              storage: 'read',
            },
            machineLabels: [label],
            canWriteCode: true,
            canSpawnChild: false,
          },
        },
      ],
      protocols: [
        {
          schemaVersion: 1,
          id: 'code-change-review/v1',
          entry: 'implement',
          autonomy: 'L1',
          maxLoops: 3,
          wakeBudgetPerHour: 6,
          judgePaths: ['tests/**'],
          observe: { seconds: 0, onRegression: 'fail' },
          nodes: {
            implement: {
              kind: 'agent',
              profile: { id: 'code-worker', version: 1 },
              timeoutSeconds: 1800,
              next: { reported: 'verify', error: '$failed' },
            },
            verify: {
              kind: 'exec',
              script: { id: verifyScript.id, version: verifyScript.version },
              runOn: 'workspace',
              timeoutSeconds: 900,
              next: { ok: 'accept', error: '$failed' },
            },
            accept: {
              kind: 'gate',
              mode: 'rule',
              checks: [
                { kind: 'exitCode', from: 'verify', equals: 0 },
                { kind: 'judgePathsUnchanged' },
              ],
              next: { pass: 'review', fail: '$failed' },
            },
            review: {
              kind: 'gate',
              mode: 'human',
              prompt: '批准已通过自动验收的代码修改？',
              next: { approve: '$succeeded', reject: '$failed', retry: 'implement' },
            },
          },
        },
      ],
      routes: [],
    },
    hint: notes.join(' '),
  }
}
