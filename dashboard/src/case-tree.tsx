import { Check, Clock3, MessageSquare } from 'lucide-react'
import { caseStatusLabels } from './kernel-contract'
import type { Case, CaseStatus, Session } from './types'
import { isLiveSession } from './session-state'
import { UIButton } from '@/components/ui'
import './case-tree.css'

export function groupByOwner<T>(items: readonly T[], owner: (item: T) => string | undefined) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = owner(item)
    if (!id) continue
    const group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return groups
}

export function dependencyWaves(items: readonly Case[]) {
  const remaining = new Map<string, number>()
  const successors = new Map<string, Case[]>()
  for (const item of items) {
    remaining.set(item.id, item.dependsOn?.length ?? 0)
    for (const id of item.dependsOn ?? []) {
      const next = successors.get(id) ?? []
      next.push(item)
      successors.set(id, next)
    }
  }
  const waves: Case[][] = []
  let ready = items.filter((item) => !remaining.get(item.id))
  while (ready.length) {
    waves.push(ready)
    const next: Case[] = []
    for (const item of ready) {
      remaining.delete(item.id)
      for (const child of successors.get(item.id) ?? []) {
        const count = remaining.get(child.id)! - 1
        remaining.set(child.id, count)
        if (!count) next.push(child)
      }
    }
    ready = next
  }
  return { waves, unresolved: items.filter((item) => remaining.has(item.id)) }
}

export function CaseMark({ status }: { status: CaseStatus }) {
  return <span className="case-mark" data-status={status} role="img" aria-label={caseStatusLabels[status]}>
    {status === 'succeeded' ? <Check size={14} /> : status === 'waiting_dependencies' ? <Clock3 size={12} /> : <i />}
  </span>
}

export function ProtocolSteps({ item }: { item: Case }) {
  const nodes = item.protocolNodes
  if (!nodes?.length) return null
  const current = nodes.findIndex((node) => node.id === item.nodeId)
  return <ol className="case-steps" aria-label="协议步骤">
    {nodes.map((node, i) => {
      const done = item.status === 'succeeded' || i < current
      const active = !done && current === i
      return <li key={node.id} aria-current={active ? 'step' : undefined}>
        {node.id}
        {done || active ? <CaseMark status={done ? 'succeeded' : item.status} /> : <span className="case-step-dot" aria-hidden="true">○</span>}
      </li>
    })}
  </ol>
}

export function WorkerLinks({ workers, open }: { workers?: readonly Session[]; open?: (id: string) => void }) {
  if (!open) return null
  return workers?.filter((worker) => !worker.archivedAt && isLiveSession(worker)).map((worker) => (
    <UIButton key={worker.id} type="button" size="sm" variant="ghost" onClick={() => open(worker.id)}>
      <MessageSquare size={12} />{worker.caseRole || worker.title} · {worker.harnessId}
    </UIButton>
  ))
}
