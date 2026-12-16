import { useEffect, useMemo, useState } from 'react'
import { KeyRound, Plus, Trash2, Variable } from 'lucide-react'
import type { PlatformApi } from './api'
import { BUILTIN_PLATFORM_VARIABLES } from './configuration-variables-contract'
import type { ConfigurationVariable } from './configuration-variables-contract'
import { FormField } from './form-controls'
import { ActionMenu, Button, Tooltip } from './ui'

export type K8sEnvRow = {
  id: string
  key: string
  value: string
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const RESERVED_ENV_KEYS = new Set(['HOME', 'PATH', 'USER', 'LOGNAME', 'PWD', 'SHLVL', '_'])

function isReservedEnvKey(key: string): boolean {
  const upper = key.toUpperCase()
  return upper.startsWith('FORKSELF_') || upper.startsWith('AI_BUILDER_') || upper.startsWith('AIB_') || RESERVED_ENV_KEYS.has(upper)
}

let nextRowSeq = 1
function makeRowId(): string {
  nextRowSeq += 1
  return `env-row-${nextRowSeq}`
}

export function envMapToRows(env?: Record<string, string>): K8sEnvRow[] {
  if (!env) return []
  return Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ id: makeRowId(), key, value }))
}

export function normalizeEnvRows(rows: readonly K8sEnvRow[]): string {
  const pairs = rows
    .filter(row => row.key.trim() !== '' || row.value.trim() !== '')
    .map(row => [row.key.trim(), row.value] as const)
  return JSON.stringify(pairs)
}

export function validateAndBuildEnvMap(rows: readonly K8sEnvRow[]): { env: Record<string, string>; error?: string } {
  const activeRows = rows.filter(row => row.key.trim() !== '' || row.value !== '')
  if (activeRows.length > 64) {
    return { env: {}, error: '最多支持配置 64 个容器环境变量。' }
  }
  const result: Record<string, string> = {}
  for (const row of activeRows) {
    const key = row.key.trim()
    if (!key) {
      return { env: {}, error: '请填写环境变量名称，或移除空白行。' }
    }
    if (!ENV_KEY_PATTERN.test(key)) {
      return { env: {}, error: `环境变量名「${key}」格式无效（仅允许字母、数字与下划线，且不能以数字开头）。` }
    }
    if (isReservedEnvKey(key)) {
      return { env: {}, error: `环境变量名「${key}」为容器运行时保留变量，请更换名称。` }
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      return { env: {}, error: `环境变量名「${key}」重复，请合并或删除重复项。` }
    }
    if (new TextEncoder().encode(row.value).length > 4096) {
      return { env: {}, error: `环境变量「${key}」的值不能超过 4096 字节。` }
    }
    result[key] = row.value
  }
  return { env: result }
}

function suggestEnvKeyFromVariable(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase()
  if (!cleaned) return 'CUSTOM_VAR'
  if (isReservedEnvKey(cleaned)) return `APP_${cleaned}`
  return /^[0-9]/.test(cleaned) ? `VAR_${cleaned}` : cleaned
}

export function K8sEnvEditor({
  api,
  rows,
  disabled = false,
  onChange,
}: {
  api: PlatformApi
  rows: K8sEnvRow[]
  disabled?: boolean
  onChange: (next: K8sEnvRow[]) => void
}) {
  const [variables, setVariables] = useState<ConfigurationVariable[]>([])

  useEffect(() => {
    if (api.hasLegacyCredential || !api.currentUser) return
    const controller = new AbortController()
    const expectedIdentity = api.identityKey
    void api.configurationVariables(controller.signal)
      .then(res => {
        if (!controller.signal.aborted && api.identityKey === expectedIdentity) {
          setVariables(res.variables)
        }
      })
      .catch(() => {
        // Optional helper list; users can still type {{var.xxx}} directly.
      })
    return () => controller.abort()
  }, [api])

  const variableMenuItems = useMemo(() => {
    const userItems = variables.map(item => {
      const placeholder = `{{${item.secret ? 'secret' : 'var'}.${item.name}}}`
      return {
        id: `${item.secret ? 'secret' : 'var'}:${item.name}`,
        label: `${placeholder}${item.secret ? '（密钥变量）' : ''}`,
        icon: item.secret ? <KeyRound size={14} /> : <Variable size={14} />,
        onSelect: () => {
          const suggestedKey = suggestEnvKeyFromVariable(item.name)
          const emptyIdx = rows.findIndex(r => !r.key.trim() && !r.value.trim())
          if (emptyIdx >= 0) {
            const updated = [...rows]
            updated[emptyIdx] = { ...updated[emptyIdx], key: suggestedKey, value: placeholder }
            onChange(updated)
          } else {
            onChange([...rows, { id: makeRowId(), key: suggestedKey, value: placeholder }])
          }
        },
      }
    })
    const builtinItems = BUILTIN_PLATFORM_VARIABLES.map(builtin => {
      const placeholder = `{{${builtin.name}}}`
      return {
        id: `builtin:${builtin.name}`,
        label: `${placeholder} · ${builtin.description}`,
        icon: <Variable size={14} />,
        onSelect: () => {
          const suggestedKey = suggestEnvKeyFromVariable(builtin.name)
          const emptyIdx = rows.findIndex(r => !r.key.trim() && !r.value.trim())
          if (emptyIdx >= 0) {
            const updated = [...rows]
            updated[emptyIdx] = { ...updated[emptyIdx], key: suggestedKey, value: placeholder }
            onChange(updated)
          } else {
            onChange([...rows, { id: makeRowId(), key: suggestedKey, value: placeholder }])
          }
        },
      }
    })
    return [...userItems, ...builtinItems]
  }, [onChange, rows, variables])

  return (
    <FormField
      label="容器环境变量（可选）"
      hint="可引用 {{var.NAME}}、{{secret.TOKEN}} 或 {{platform.origin}}。FORKSELF_、AI_BUILDER_ 和 AIB_ 前缀由平台保留。出网代理请在目标 Namespace 的 ai-builder-cluster-env ConfigMap 中配置。"
    >
      <div className="k8s-env-editor">
        {rows.length > 0 ? (
          <div className="k8s-env-rows">
            {rows.map((row, index) => (
              <div className="k8s-env-row" key={row.id}>
                <input
                  className="mono k8s-env-key"
                  aria-label={`环境变量名 ${index + 1}`}
                  placeholder="KEY（如 APP_ENV）"
                  maxLength={128}
                  disabled={disabled}
                  value={row.key}
                  onChange={event => {
                    const updated = [...rows]
                    updated[index] = { ...row, key: event.target.value }
                    onChange(updated)
                  }}
                />
                <input
                  className="mono k8s-env-val"
                  aria-label={`环境变量值 ${index + 1}`}
                  placeholder="VALUE 或 {{var.NAME}} / {{secret.NAME}}"
                  maxLength={4096}
                  disabled={disabled}
                  value={row.value}
                  onChange={event => {
                    const updated = [...rows]
                    updated[index] = { ...row, value: event.target.value }
                    onChange(updated)
                  }}
                />
                <Tooltip content="移除此环境变量">
                  <Button
                    variant="quiet"
                    className="icon-button"
                    aria-label={`移除环境变量 ${row.key || index + 1}`}
                    disabled={disabled}
                    onClick={() => onChange(rows.filter((_, idx) => idx !== index))}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </Button>
                </Tooltip>
              </div>
            ))}
          </div>
        ) : null}

        <div className="k8s-env-actions">
          <Button
            variant="quiet"
            size="sm"
            disabled={disabled || rows.length >= 64}
            onClick={() => onChange([...rows, { id: makeRowId(), key: '', value: '' }])}
          >
            <Plus size={14} aria-hidden="true" />
            添加环境变量
          </Button>
          {variableMenuItems.length > 0 ? (
            <ActionMenu
              label="插入平台变量"
              icon={<Variable size={14} />}
              items={variableMenuItems.map(item => ({
                ...item,
                disabled: disabled || rows.length >= 64,
              }))}
            />
          ) : null}
        </div>
      </div>
    </FormField>
  )
}
