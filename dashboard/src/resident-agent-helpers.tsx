import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Bot, GitFork, RefreshCw, Shield, Wrench } from 'lucide-react'
import { Checkbox, Textarea } from '@/components/ui'
import { FormField } from './form-controls'
import type {
  ProjectBoundDeviceMode,
  ResidentAgent,
  ResidentAgentRoleKind,
  ResidentAgentScope,
  ResidentAutomationScope,
  Session,
} from './types'
import { residentAutomationScopeLabels, residentAutomationScopes } from './types'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

export const RESIDENT_DEVICE_MODE_OPTIONS: ReadonlyArray<{ value: ProjectBoundDeviceMode; label: string }> = [
  { value: 'read_only', label: '只读查日志' },
  { value: 'ask', label: '需确认' },
  { value: 'allow', label: '允许自动执行' },
]

// Session and role updates arrive independently. A late session list may
// contain only the predecessor, which is still useful for history.
export function currentResidentSession(agent: ResidentAgent, configured?: Session, newestLive?: Session) {
  const liveEpoch = newestLive?.residentEpoch ?? 0
  if (newestLive && (liveEpoch > agent.epoch || (!agent.activeSessionId && liveEpoch === agent.epoch))) {
    return newestLive
  }
  return configured?.archivedAt ? undefined : configured
}

export function ResidentRoleIcon({ roleKind, size = 14 }: { roleKind: ResidentAgentRoleKind; size?: number }) {
  switch (roleKind) {
    case 'router':
      return <GitFork size={size} aria-hidden="true" />
    case 'healer':
      return <Wrench size={size} aria-hidden="true" />
    default:
      return <Bot size={size} aria-hidden="true" />
  }
}

export function ResidentScopeIcon({ scope, size = 14 }: { scope: ResidentAgentScope; size?: number }) {
  if (scope === 'system') return <Shield size={size} aria-hidden="true" />
  return <Bot size={size} aria-hidden="true" />
}

export type ResidentAgentTreeNode = {
  agent: ResidentAgent
  depth: number
  children: ResidentAgentTreeNode[]
}

function compareResidentAgents(a: ResidentAgent, b: ResidentAgent): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
  if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt)
  return a.id.localeCompare(b.id)
}

export function buildResidentAgentTree(agents: readonly ResidentAgent[]): ResidentAgentTreeNode[] {
  const sorted = [...agents].sort(compareResidentAgents)
  const byId = new Map(sorted.map((agent) => [agent.id, agent]))
  const nodeMap = new Map<string, ResidentAgentTreeNode>(
    sorted.map((agent) => [agent.id, { agent, depth: 1, children: [] }]),
  )

  function findParent(agent: ResidentAgent): ResidentAgentTreeNode | undefined {
    const visited = new Set([agent.id])
    let cursor = agent.parentAgentId
    while (cursor) {
      if (visited.has(cursor)) return undefined
      visited.add(cursor)
      const direct = nodeMap.get(cursor)
      if (direct) return direct
      cursor = byId.get(cursor)?.parentAgentId
    }
    return undefined
  }

  const roots: ResidentAgentTreeNode[] = []
  for (const agent of sorted) {
    const node = nodeMap.get(agent.id)!
    const parent = findParent(agent)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }

  function assignDepth(nodes: ResidentAgentTreeNode[], depth: number) {
    for (const node of nodes) {
      node.depth = depth
      if (node.children.length > 0) assignDepth(node.children, depth + 1)
    }
  }
  assignDepth(roots, 1)
  return roots
}

export function flattenResidentAgentTree(nodes: readonly ResidentAgentTreeNode[]): ResidentAgentTreeNode[] {
  const out: ResidentAgentTreeNode[] = []
  const visit = (list: readonly ResidentAgentTreeNode[]) => {
    for (const node of list) {
      out.push(node)
      if (node.children.length > 0) visit(node.children)
    }
  }
  visit(nodes)
  return out
}

export function collectDescendantIds(agentId: string, agents: readonly ResidentAgent[]): Set<string> {
  const blocked = new Set<string>([agentId])
  let changed = true
  while (changed) {
    changed = false
    for (const agent of agents) {
      if (agent.parentAgentId && blocked.has(agent.parentAgentId) && !blocked.has(agent.id)) {
        blocked.add(agent.id)
        changed = true
      }
    }
  }
  return blocked
}

export function residentScopeLabel(scope: ResidentAgentScope, projectName?: string): string {
  if (scope === 'system') return '系统守护'
  if (scope === 'project') return projectName ? `项目 · ${projectName}` : '项目分身'
  return '我的分身'
}

export function residentScopePermissionSummary(scope: ResidentAgentScope): string {
  if (scope === 'system') return '可访问系统全局资源与运维状态，不直接操作私人或未授权项目内容。'
  if (scope === 'project') return '仅在当前项目边界内协作，遵循项目成员角色与工作区授权。'
  return '默认只操作个人资源。项目委托与自动化配置需要分别授权。'
}

export function parentPathOf(current: string, roots: readonly string[], os?: string): string | null {
  const trimmed = current.trim()
  if (!trimmed) return null
  const isWin = os?.toLowerCase().includes('win') || /^[a-zA-Z]:[\\/]/.test(trimmed)
  const sep = isWin ? '\\' : '/'
  const normalized = trimmed.replace(/[\\/]+$/, '')
  if (roots.some((root) => root.replace(/[\\/]+$/, '').toLowerCase() === normalized.toLowerCase())) {
    return ''
  }
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  if (idx <= 0) return ''
  const parent = normalized.slice(0, idx)
  if (isWin && /^[a-zA-Z]:$/.test(parent)) return `${parent}${sep}`
  return parent
}

export function ResidentPermissionBox({
  formId,
  scope,
  projectName,
  allowProjectDelegate,
  showAutomationScopes,
  automationScopes,
  busy,
  onToggleAutomationScope,
}: {
  formId: string
  scope: ResidentAgentScope
  projectName?: string
  allowProjectDelegate?: boolean
  showAutomationScopes: boolean
  automationScopes: readonly string[]
  busy: boolean
  onToggleAutomationScope: (item: ResidentAutomationScope, checked: boolean) => void
}) {
  return (
    <div className="resident-permission-box" aria-label="权限范围">
      <div className="resident-permission-head">
        <Shield size={14} aria-hidden="true" />
        <span>权限范围 · {residentScopeLabel(scope, projectName)}</span>
      </div>
      <p className="field-hint">{residentScopePermissionSummary(scope)}</p>
      {showAutomationScopes ? (
        <div className="resident-automation-scopes" role="group" aria-label="自动化能力授权">
          {residentAutomationScopes.filter(item => item !== 'project_delegate' || allowProjectDelegate).map((item) => {
            const checkboxId = `${formId}-scope-${item}`
            return (
              <label key={item} className="resident-checkbox-label" htmlFor={checkboxId}>
                <Checkbox
                  id={checkboxId}
                  checked={automationScopes.includes(item)}
                  disabled={busy}
                  onCheckedChange={(checked) => onToggleAutomationScope(item, checked === true)}
                />
                <span>{residentAutomationScopeLabels[item]}</span>
              </label>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export function RolloverResidentAgentModal({
  agent,
  onClose,
  onConfirm,
}: {
  agent: ResidentAgent
  onClose: () => void
  onConfirm: (note: string) => Promise<void>
}) {
  const noteId = useId()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await onConfirm(note.trim())
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`开启新对话 · ${agent.name}`} close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Notice tone="info">
          {agent.activeSessionId ? '当前对话将结束，未发送的消息会转到新对话。你仍可在「历史对话」查看原记录。' : '分身会按已保存的配置开启第一段对话。'}
        </Notice>
        <FormField label="交接备注（可选）" htmlFor={noteId}>
          <Textarea
            id={noteId}
            rows={3}
            placeholder="例如：优先继续跟进昨天的构建队列超时问题"
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          <span className="field-hint">备注会发给新对话。设备、模型和 Harness 都未改变时，还会附上可用的最后一段回复，最多 1200 字。</span>
        </FormField>
        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            <RefreshCw size={13} />{busy ? '交接中…' : '开启新对话'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
