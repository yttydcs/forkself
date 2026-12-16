import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Braces, Check, Lock } from 'lucide-react'
import type { ConfigurationCategory, ConfigurationInput, ConfigurationKind } from './resource-contract'
import { validResourceFilename } from './resource-contract'
import {
  BUILTIN_PLATFORM_VARIABLES,
  extractConfigurationVariables,
  variableSyntax,
} from './configuration-variables-contract'
import type { ConfigurationVariablesResponse } from './configuration-variables-contract'
import { FormField } from './form-controls'
import { SelectControl } from './select-control'
import { Button, Tooltip } from './ui'
import { ConfigurationContentEditor } from './configuration-content-editor'
import './configuration-variables.css'

const categoryTextFilenames: Record<ConfigurationCategory, string> = {
  skill: 'SKILL.md',
  instructions: 'AGENTS.md',
  mcp: 'mcp.txt',
  harness: 'settings.txt',
  command: 'commands.md',
  general: 'configuration.txt',
}

const categoryJsonFilenames: Record<ConfigurationCategory, string> = {
  skill: 'SKILL.md',
  instructions: 'AGENTS.json',
  mcp: 'mcp.json',
  harness: 'settings.json',
  command: 'commands.json',
  general: 'configuration.json',
}

const formats = [{ value: 'text', label: '文本' }, { value: 'json', label: 'JSON' }]

function nextFilenameForKind(
  currentFilename: string,
  currentKind: ConfigurationKind,
  nextKind: ConfigurationKind,
  category: ConfigurationCategory,
): string | undefined {
  if (nextKind === currentKind || nextKind === 'skill') return undefined
  const trimmed = currentFilename.trim()
  if (nextKind === 'json') {
    if (!trimmed || trimmed === categoryTextFilenames[category] || trimmed === 'configuration.txt') {
      return categoryJsonFilenames[category]
    }
    if (!trimmed.toLowerCase().endsWith('.json')) {
      const stem = trimmed.replace(/\.(?:txt|md)$/i, '')
      return `${stem || 'configuration'}.json`
    }
    return undefined
  }
  if (!trimmed || trimmed === categoryJsonFilenames[category] || trimmed === 'configuration.json') {
    return categoryTextFilenames[category]
  }
  if (trimmed.toLowerCase().endsWith('.json')) {
    const stem = trimmed.slice(0, -5)
    return `${stem || 'configuration'}.txt`
  }
  return undefined
}

export function emptyConfiguration(category: ConfigurationCategory = 'skill'): ConfigurationInput {
  const kind: ConfigurationKind = category === 'skill' ? 'skill' : category === 'mcp' || category === 'harness' ? 'json' : 'text'
  const filename = kind === 'json' ? categoryJsonFilenames[category] : categoryTextFilenames[category]
  return { name: '', category, kind, filename, content: '' }
}

export function validateConfiguration(draft: ConfigurationInput, maxBytes?: number) {
  if (!draft.name.trim()) throw new Error('请给配置起一个名字。')
  if (!validResourceFilename(draft.filename)) throw new Error('文件名不能包含路径或控制字符。')
  if (draft.kind === 'json') { try { JSON.parse(draft.content) } catch { throw new Error('JSON 格式无效，请修正后保存。') } }
  if (draft.kind === 'skill' && !draft.filename.toLowerCase().endsWith('.md')) throw new Error('Skill 文件名需要以 .md 结尾。')
  if (draft.kind === 'json' && !draft.filename.toLowerCase().endsWith('.json')) throw new Error('JSON 文件名需要以 .json 结尾。')
  if (maxBytes !== undefined && new TextEncoder().encode(draft.content).length > maxBytes) throw new Error(`配置不能超过 ${maxBytes < 1024 ? `${maxBytes} B` : maxBytes < 1048576 ? `${(maxBytes / 1024).toFixed(1)} KB` : `${(maxBytes / 1048576).toFixed(1)} MB`}。`)
}

export function ConfigurationFields({
  draft,
  category,
  creating = false,
  disabled = false,
  resourceKey,
  variables,
  onEnsureVariables,
  onOpenVariables,
  onSave,
  onChange,
}: {
  draft: ConfigurationInput
  category: ConfigurationCategory
  creating?: boolean
  disabled?: boolean
  resourceKey?: string
  variables?: ConfigurationVariablesResponse | null
  onEnsureVariables?: () => void
  onOpenVariables?: (prefill?: { name: string; secret: boolean }) => void
  onSave?: () => void
  onChange: (next: Partial<ConfigurationInput>) => void
}) {
  const id = useId()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const fixedFormat = category === 'skill' || (category === 'mcp' && (creating || draft.kind === 'json'))
  const references = extractConfigurationVariables(draft.content)
  const needsVariables = references.some(ref => ref.namespace !== 'platform') || references.length > 0
  useEffect(() => {
    if (needsVariables && !variables) onEnsureVariables?.()
  }, [needsVariables, variables, onEnsureVariables])
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const mcpHint = category === 'mcp'
    ? draft.kind === 'json'
      ? '单条 HTTP MCP JSON（含 name、transport: "http"、url），支持 {{platform.origin}}、{{var.*}}、{{secret.*}} 变量，认证可使用 bearerToken 或 bearerTokenEnvVar。'
      : '当前保留文本格式；如需自动同步，请切换为 JSON 格式。'
    : undefined

  const builtinItems = variables?.builtins.length ? variables.builtins : BUILTIN_PLATFORM_VARIABLES
  const knownBuiltinNames = new Set(builtinItems.map(item => item.name))
  const definedByName = new Map((variables?.variables ?? []).map(entry => [entry.name, entry]))

  function insertToken(token: string) {
    const separator = draft.content && !draft.content.endsWith('\n') && !draft.content.endsWith(' ') && !draft.content.endsWith('"') && !draft.content.endsWith('`') ? ' ' : ''
    onChange({ content: `${draft.content}${separator}${token}` })
    setMenuOpen(false)
  }

  return <>
    <div className={`configuration-form-fields${fixedFormat ? ' configuration-form-fields-single' : ' configuration-form-fields-with-format'}`}>
      <FormField label="配置名称" required htmlFor={`${id}-name`}><input id={`${id}-name`} placeholder="例如：代码审查" value={draft.name} onChange={event => onChange({ name: event.target.value })} /></FormField>
      {!fixedFormat ? <FormField label="配置文件名" required htmlFor={`${id}-filename`}><input id={`${id}-filename`} value={draft.filename} onChange={event => onChange({ filename: event.target.value })} /></FormField> : null}
      {!fixedFormat ? (
        <FormField label="配置类型">
          <SelectControl label="配置类型" value={draft.kind} options={formats} onChange={value => {
            const nextKind = value as ConfigurationKind
            const nextFilename = nextFilenameForKind(draft.filename, draft.kind, nextKind, category)
            onChange({ kind: nextKind, category, ...(nextFilename !== undefined ? { filename: nextFilename } : {}) })
          }} />
        </FormField>
      ) : null}
    </div>
    <FormField
      className="configuration-content-field"
      label={<span id={`${id}-content-label`}>配置内容</span>}
      action={
        <div className="configuration-content-actions" ref={menuRef}>
          {onEnsureVariables || onOpenVariables ? (
            <div className="configuration-variable-insert">
              <Button
                size="sm"
                variant="quiet"
                disabled={disabled}
                aria-expanded={menuOpen}
                onClick={() => {
                  const next = !menuOpen
                  setMenuOpen(next)
                  if (next && !variables) onEnsureVariables?.()
                }}
              >
                <Braces size={13} />插入变量
              </Button>
              {menuOpen ? (
                <div className="configuration-variable-menu" role="menu" aria-label="可用配置变量">
                  <div className="configuration-variable-menu-label">平台内置（按设备自动解析）</div>
                  {builtinItems.map(item => {
                    const token = `{{${item.name}}}`
                    return (
                      <button type="button" role="menuitem" className="configuration-variable-menu-item" key={item.name} onClick={() => insertToken(token)}>
                        <code>{token}</code>
                        <span>内置</span>
                      </button>
                    )
                  })}
                  {variables?.variables.length ? (
                    <>
                      <div className="configuration-variable-menu-label">自定义变量</div>
                      {variables.variables.map(entry => {
                        const token = variableSyntax(entry.name, entry.secret)
                        return (
                          <button type="button" role="menuitem" className="configuration-variable-menu-item" key={entry.name} onClick={() => insertToken(token)}>
                            <code>{token}</code>
                            <span>{entry.secret ? '密钥' : '普通'}</span>
                          </button>
                        )
                      })}
                    </>
                  ) : null}
                  {onOpenVariables ? (
                    <div className="configuration-variable-menu-footer">
                      <button type="button" role="menuitem" className="configuration-variable-menu-item" onClick={() => { setMenuOpen(false); onOpenVariables() }}>
                        <span>管理配置变量…</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {fixedFormat ? <span className="configuration-format-tag">{category === 'skill' ? 'Markdown Skill' : 'HTTP MCP JSON'}</span> : null}
        </div>
      }
      hint={mcpHint}
    >
      <ConfigurationContentEditor
        id={`${id}-content`}
        aria-label="配置内容"
        aria-labelledby={`${id}-content-label`}
        kind={draft.kind}
        category={category}
        filename={draft.filename}
        value={draft.content}
        disabled={disabled}
        resourceKey={resourceKey}
        onSave={onSave}
        onChange={value => onChange({ content: value })}
      />
      {references.length ? (
        <div className="configuration-variable-chips" aria-label="已引用的配置变量">
          {references.map(ref => {
            if (ref.namespace === 'platform') {
              const valid = knownBuiltinNames.has(ref.fullName)
              if (!valid) {
                return (
                  <span className="configuration-variable-chip configuration-variable-chip-warn" key={ref.fullName}>
                    <AlertTriangle size={12} /><code>{ref.raw}</code>未知内置变量
                  </span>
                )
              }
              return (
                <Tooltip key={ref.fullName} content="同步到设备时按目标设备地址自动替换">
                  <span className="configuration-variable-chip">
                    <Braces size={11} /><code>{ref.raw}</code>按设备自动解析
                  </span>
                </Tooltip>
              )
            }
            if (!variables) {
              return (
                <span className="configuration-variable-chip" key={ref.fullName}>
                  {ref.namespace === 'secret' ? <Lock size={11} /> : <Braces size={11} />}
                  <code>{ref.raw}</code>
                </span>
              )
            }
            const defined = definedByName.get(ref.name)
            const expectedSecret = ref.namespace === 'secret'
            if (!defined) {
              return onOpenVariables ? (
                <button
                  type="button"
                  className="configuration-variable-chip configuration-variable-chip-warn"
                  key={ref.fullName}
                  onClick={() => onOpenVariables({ name: ref.name, secret: expectedSecret })}
                >
                  <AlertTriangle size={12} /><code>{ref.raw}</code>未配置 · 去设置
                </button>
              ) : (
                <span className="configuration-variable-chip configuration-variable-chip-warn" key={ref.fullName}>
                  <AlertTriangle size={12} /><code>{ref.raw}</code>未配置
                </span>
              )
            }
            if (defined.secret !== expectedSecret) {
              const suggestion = variableSyntax(defined.name, defined.secret)
              return (
                <span className="configuration-variable-chip configuration-variable-chip-warn" key={ref.fullName}>
                  <AlertTriangle size={12} /><code>{ref.raw}</code>请改用 {suggestion}
                </span>
              )
            }
            return (
              <span className="configuration-variable-chip configuration-variable-chip-ok" key={ref.fullName}>
                <Check size={11} /><code>{ref.raw}</code>{defined.secret ? '已加密配置' : '已配置'}
              </span>
            )
          })}
        </div>
      ) : null}
    </FormField>
  </>
}
