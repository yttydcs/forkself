import { useState } from 'react'
import { Badge, Input, Textarea, UIButton } from '@/components/ui'
import { caseStatuses, parseProposalRequest } from './kernel-contract'
import type { Case, CaseStatus, HandoffCaseInput, HandoffChildPlan, Session, Workspace } from './types'
import { Notice } from './ui'
import { errorMessage } from './use-platform'
import { groupByOwner } from './case-tree'
import { CaseDagGraph, type DagNode } from './case-dag'

export function friendlyWorkspace(session: Session, workspace?: Workspace | null) {
  return [session.workspaceName, session.workspaceBranch, workspace?.name, workspace?.branchName]
    .find((name) => name && !/^ws_[^/\\]+$/.test(name)) || '当前工作区'
}

function toPlanDagNodes(plans: readonly HandoffChildPlan[]): DagNode[] {
  return plans.map((plan) => ({
    id: plan.key,
    key: plan.key,
    title: plan.title,
    protocolId: plan.protocolId,
    dependsOn: plan.dependsOn,
    children: plan.children?.length ? toPlanDagNodes(plan.children) : undefined,
  }))
}

export type Resolution = { status: 'approved' | 'dismissed'; caseId?: string }
export type ProposalActions = {
  approve: (input: HandoffCaseInput) => Promise<Case>
  dismiss: (proposalId: string) => Promise<unknown>
}

export function ProposalCard({ data, resolution, session, workspaces, actions, open }: {
  data: Record<string, unknown>
  resolution?: Resolution
  session: Session
  workspaces?: Record<string, Workspace>
  actions?: ProposalActions
  open?: (id: string) => void
}) {
  const [result, setResult] = useState<Resolution>()
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState<string>()
  const [objective, setObjective] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const proposalId = typeof data.proposalId === 'string' ? data.proposalId.trim() : ''
  let request
  try {
    request = parseProposalRequest(data.request)
  } catch (caught) {
    return <Notice tone="error">事项提案无效：{errorMessage(caught)}</Notice>
  }
  if (!proposalId || data.status !== 'pending') return <Notice tone="error">事项提案缺少标识或状态无效</Notice>
  const state = resolution ?? result
  const input = { ...request, title: title ?? request.title, objective: objective ?? request.objective, proposalId, sessionId: session.id }
  const workspaceId = request.workspaceId || session.workspaceId
  const workspace = workspaceId ? workspaces?.[workspaceId] : undefined
  const label = workspaceId === session.workspaceId ? friendlyWorkspace(session, workspace) : workspace?.name || '指定工作区'
  async function submit(approve: boolean) {
    if (!actions || busy || state) return
    setBusy(true)
    setError('')
    try {
      if (approve) {
        const created = await actions.approve({ ...input, title: input.title.trim(), objective: input.objective.trim() })
        setResult({ status: 'approved', caseId: created.id })
      } else {
        await actions.dismiss(proposalId)
        setResult({ status: 'dismissed' })
      }
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }
  return <section className="case-handoff-card case-proposal-card" aria-label="后台事项提案">
    <div className="case-handoff-card-top">
      <strong className="case-handoff-card-title">{input.title}</strong>
      <div className="case-handoff-card-badges">
        <Badge variant={state?.status === 'approved' ? 'success' : 'outline'}>
          {state ? state.status === 'approved' ? '已批准' : '已取消' : '待确认'}
        </Badge>
        {state?.status === 'approved' && state.caseId && open ? (
          <UIButton variant="ghost" size="sm" onClick={() => open(state.caseId!)}>事项总览</UIButton>
        ) : null}
      </div>
    </div>
    {editing && !state ? (
      <div className="grid gap-2">
        <div className="case-line">
          <span>执行协议：{request.protocolId}</span>
          {workspaceId ? <span>· {label}</span> : null}
        </div>
        <Input aria-label="提案标题" disabled={busy} value={input.title} onChange={(e) => setTitle(e.target.value)} />
        <Textarea aria-label="提案目标" disabled={busy} value={input.objective} onChange={(e) => setObjective(e.target.value)} />
      </div>
    ) : input.objective ? (
      <p className="case-handoff-card-summary">{input.objective}</p>
    ) : null}
    {request.children?.length ? <CaseDagGraph nodes={toPlanDagNodes(request.children)} mode="compact" ariaLabel="里程碑依赖 DAG 图" /> : null}
    {error && !state && <Notice tone="error">{error}</Notice>}
    {!state && actions && <div className="case-handoff-card-actions">
      <UIButton size="sm" disabled={busy || !input.title.trim() || !input.objective.trim()} onClick={() => void submit(true)}>确认启动</UIButton>
      <UIButton variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(!editing)}>{editing ? '收起微调' : '展开微调'}</UIButton>
      <UIButton variant="ghost" size="sm" disabled={busy} onClick={() => void submit(false)}>取消</UIButton>
    </div>}
  </section>
}

type Milestone = {
  id: string
  key?: string
  title: string
  status: CaseStatus
  dependsOn?: string[]
  children?: Milestone[]
}

function noticeChildren(raw: unknown): Milestone[] {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new Error('子事项应为列表')
  return raw.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.title !== 'string' ||
      !caseStatuses.includes(entry.status) || (entry.key != null && typeof entry.key !== 'string') ||
      (entry.dependsOn != null && (!Array.isArray(entry.dependsOn) || entry.dependsOn.some((id: unknown) => typeof id !== 'string')))) {
      throw new Error('子事项数据不完整')
    }
    return { ...entry, children: noticeChildren(entry.children) }
  })
}

export function LiveMilestones({ root, raw, cases, sessions, open, openSession }: {
  root: string
  raw: unknown
  cases: readonly Case[]
  sessions: readonly Session[]
  open?: (id: string) => void
  openSession?: (id: string) => void
}) {
  const children = groupByOwner(cases, (item) => item.parentCaseId)
  const workers = groupByOwner(sessions, (session) => session.caseId)
  const live = new Map(cases.map((item) => [item.id, item]))
  const visited = new Set([root])
  let done = 0
  function buildNodes(parent: string, snapshot: Milestone[]): DagNode[] {
    const merged = new Map(snapshot.map((child) => [child.id, child]))
    for (const child of children.get(parent) ?? []) {
      merged.set(child.id, { ...merged.get(child.id), ...child })
    }
    const result: DagNode[] = []
    for (const entry of merged.values()) {
      if (visited.has(entry.id)) continue
      visited.add(entry.id)
      const item = { ...entry, ...live.get(entry.id) }
      if (item.status === 'succeeded') done++
      const subNodes = buildNodes(item.id, item.children ?? [])
      result.push({
        id: item.id,
        key: item.key,
        title: item.title,
        status: item.status,
        dependsOn: item.dependsOn,
        childCount: subNodes.length || item.childCount,
        children: subNodes.length ? subNodes : undefined,
        workers: workers.get(item.id),
      })
    }
    return result
  }
  try {
    const dagNodes = buildNodes(root, noticeChildren(raw))
    if (!dagNodes.length) return null
    return (
      <div className="grid gap-1.5">
        <span className="case-detail-meta-text">已完成 {done}/{visited.size - 1}</span>
        <CaseDagGraph nodes={dagNodes} mode="compact" onOpenNode={open} onOpenSession={openSession} ariaLabel="子事项实时依赖图" />
      </div>
    )
  } catch (caught) {
    return <Notice tone="error">里程碑加载失败：{errorMessage(caught)}</Notice>
  }
}
