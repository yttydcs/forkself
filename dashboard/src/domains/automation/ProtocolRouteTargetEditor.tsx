import { Checkbox, Input } from '@/components/ui'

export const PROTOCOL_ACTIVE_KEY_FIELDS = [
  { id: 'sourceId', label: '事件源' },
  { id: 'eventType', label: '事件类型' },
  { id: 'subjectId', label: '关联对象' },
  { id: 'originRef', label: '来源标识' },
] as const

export type ProtocolActiveKeyField = (typeof PROTOCOL_ACTIVE_KEY_FIELDS)[number]['id']

export type ProtocolTargetConfig = {
  activeKey: { fields: ProtocolActiveKeyField[] }
  coalesceSeconds: number
  cooldownSeconds: number
}

export function normalizeProtocolTargetConfig(raw?: Record<string, unknown>): ProtocolTargetConfig {
  const activeKeyObj = raw?.activeKey && typeof raw.activeKey === 'object' && !Array.isArray(raw.activeKey)
    ? (raw.activeKey as Record<string, unknown>)
    : null
  const rawFields = Array.isArray(activeKeyObj?.fields) ? activeKeyObj.fields : []
  const allowed = new Set<string>(PROTOCOL_ACTIVE_KEY_FIELDS.map((f) => f.id))
  const fields: ProtocolActiveKeyField[] = []
  for (const item of rawFields) {
    if (typeof item === 'string' && allowed.has(item) && !fields.includes(item as ProtocolActiveKeyField)) {
      fields.push(item as ProtocolActiveKeyField)
    }
  }
  const coalesceSeconds =
    typeof raw?.coalesceSeconds === 'number' && Number.isFinite(raw.coalesceSeconds)
      ? Math.min(86400, Math.max(0, Math.trunc(raw.coalesceSeconds)))
      : 60
  const cooldownSeconds =
    typeof raw?.cooldownSeconds === 'number' && Number.isFinite(raw.cooldownSeconds)
      ? Math.min(86400, Math.max(0, Math.trunc(raw.cooldownSeconds)))
      : 300
  return {
    activeKey: { fields: fields.length > 0 ? fields : ['sourceId', 'eventType'] },
    coalesceSeconds,
    cooldownSeconds,
  }
}

export function ProtocolRouteTargetEditor({
  index,
  config,
  disabled = false,
  onChange,
}: {
  index: number
  config: ProtocolTargetConfig
  disabled?: boolean
  onChange: (next: ProtocolTargetConfig) => void
}) {
  function toggleField(field: ProtocolActiveKeyField, checked: boolean) {
    const current = config.activeKey.fields
    if (checked) {
      if (current.includes(field) || current.length >= 4) return
      onChange({ ...config, activeKey: { fields: [...current, field] } })
      return
    }
    if (current.length <= 1) return
    onChange({ ...config, activeKey: { fields: current.filter((item) => item !== field) } })
  }

  return (
    <div className="grid gap-2.5 pt-1" aria-label={`目标 ${index + 1} 协议聚合策略`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span>归并维度：</span>
        {PROTOCOL_ACTIVE_KEY_FIELDS.map((field) => {
          const checked = config.activeKey.fields.includes(field.id)
          const id = `proto-key-${index}-${field.id}`
          return (
            <label key={field.id} htmlFor={id} className="inline-flex cursor-pointer items-center gap-1.5 text-foreground">
              <Checkbox
                id={id}
                checked={checked}
                disabled={disabled || (checked && config.activeKey.fields.length <= 1)}
                onCheckedChange={(state) => toggleField(field.id, state === true)}
              />
              <span>{field.label}</span>
            </label>
          )
        })}
      </div>
      <div className="msg-route-entry-row">
        <label className="grid gap-1 text-xs text-muted-foreground">
          <span>聚合等待（秒）</span>
          <Input
            type="number"
            min={0}
            max={86400}
            className="font-mono"
            aria-label={`目标 ${index + 1} 聚合等待秒数`}
            value={config.coalesceSeconds}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...config,
                coalesceSeconds: Math.min(86400, Math.max(0, Math.trunc(Number(event.target.value) || 0))),
              })
            }
          />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          <span>冷却间隔（秒）</span>
          <Input
            type="number"
            min={0}
            max={86400}
            className="font-mono"
            aria-label={`目标 ${index + 1} 冷却间隔秒数`}
            value={config.cooldownSeconds}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...config,
                cooldownSeconds: Math.min(86400, Math.max(0, Math.trunc(Number(event.target.value) || 0))),
              })
            }
          />
        </label>
      </div>
    </div>
  )
}
