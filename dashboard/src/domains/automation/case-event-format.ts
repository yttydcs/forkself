import { caseQueueReasonLabel } from '@/kernel-contract'
import type { CaseClaimFinding, CaseEvent } from '@/kernel-contract'

export type CaseEventCategory = 'fact' | 'claim' | 'lifecycle'

export type FormattedCaseEvent = {
  seq: number
  attempt: number
  recordedAt: string
  category: CaseEventCategory
  badgeLabel: string
  title: string
  detailLines: string[]
  findings?: CaseClaimFinding[]
  actorLabel: string
}

const FACT_EVENT_TYPES = new Set([
  'case.fact_recorded',
  'case.gate_evaluated',
  'case.base_pinned',
  'case.candidate_pinned',
  'case.integration_ready',
  'case.child_integrated',
  'case.merged_back',
])

const FACT_KIND_LABELS: Record<string, string> = {
  script_exit: '脚本执行退出码',
  git_diff: '代码差异核验',
  metric: '验收指标采样',
  artifact: '产物摘要核验',
  integration: '子事项汇流核验',
}

const EVENT_TYPE_TITLES: Record<string, string> = {
  'case.created': '创建后台事项',
  'case.signal_received': '收到触发信号',
  'case.route_woken': '触发路由唤醒调度',
  'case.queued': '进入等待队列',
  'case.lease_granted': '已分配执行机器与租约',
  'case.lease_renewed': '续期执行租约',
  'case.agent_dispatched': '已派发智能体执行',
  'case.fact_recorded': '平台记录客观事实',
  'case.claim_recorded': '智能体提交进度汇报',
  'case.execution_finished': '节点执行结束',
  'case.lease_lost': '执行租约失效',
  'case.gate_evaluated': '门禁规则评估完成',
  'case.decision_requested': '等待人工确认决策',
  'case.decision_recorded': '已记录人工决策',
  'case.child_created': '已创建子事项',
  'case.child_settled': '子事项已结算',
  'case.base_pinned': '已锁定代码基线提交',
  'case.candidate_pinned': '已锁定候选提交',
  'case.integration_ready': '集成分支已就绪',
  'case.child_integrated': '子事项已合入集成分支',
  'case.merged_back': '已合回目标工作区',
  'case.timer_fired': '定时检查触发',
  'case.retry_requested': '发起重试执行',
  'case.blocked': '事项进入阻塞暂停',
  'case.canceled': '事项已取消',
}

const ACTOR_KIND_LABELS: Record<string, string> = {
  user: '用户',
  session: '执行会话',
  system: '平台调度',
  kernel: '事项内核',
  scheduler: '调度器',
  handoff: '对话交接',
  messaging: '消息路由',
  node: '执行节点',
  feishu: '飞书审批',
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function shortCommit(sha: unknown): string {
  if (typeof sha !== 'string') return ''
  const trimmed = sha.trim()
  return trimmed.length > 10 ? trimmed.slice(0, 10) : trimmed
}

export function formatEvidenceValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? '通过' : '未通过'
  if (typeof value === 'number' || typeof value === 'string') return String(value)
  const obj = asObj(value)
  if (obj) {
    const parts: string[] = []
    if (typeof obj.integratedHead === 'string' && obj.integratedHead) {
      parts.push(`集成提交 ${shortCommit(obj.integratedHead)}`)
    } else if (typeof obj.headCommit === 'string' && obj.headCommit) {
      parts.push(`提交 ${shortCommit(obj.headCommit)}`)
    }
    if (typeof obj.childHead === 'string' && obj.childHead) {
      parts.push(`子提交 ${shortCommit(obj.childHead)}`)
    }
    if (typeof obj.exitCode === 'number') {
      parts.push(`退出码 ${obj.exitCode}`)
    }
    if (typeof obj.allChildrenIntegrated === 'boolean') {
      parts.push(obj.allChildrenIntegrated ? '子事项已全部汇流' : '部分子事项待汇流')
    }
    if (parts.length > 0) return parts.join(' · ')
  }
  try {
    const text = JSON.stringify(value)
    return text.length > 140 ? `${text.slice(0, 140)}…` : text
  } catch {
    return '结构化结果'
  }
}

export function classifyCaseEvent(type: string): CaseEventCategory {
  if (type === 'case.claim_recorded') return 'claim'
  if (FACT_EVENT_TYPES.has(type)) return 'fact'
  return 'lifecycle'
}

export function formatCaseEvent(event: CaseEvent): FormattedCaseEvent {
  const category = classifyCaseEvent(event.type)
  const payload = asObj(event.payload)
  const detailLines: string[] = []
  let findings: CaseClaimFinding[] | undefined
  let title = EVENT_TYPE_TITLES[event.type] ?? '状态更新'

  if (event.type === 'case.fact_recorded' && payload) {
    const kind = typeof payload.kind === 'string' ? payload.kind : ''
    const nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : ''
    const kindLabel = FACT_KIND_LABELS[kind] ?? '平台事实'
    title = nodeId ? `${kindLabel} · ${nodeId}` : kindLabel
    const values = asObj(payload.values)
    if (kind === 'script_exit' && values) {
      const exitCode = typeof values.exitCode === 'number' ? values.exitCode : undefined
      detailLines.push(`退出码：${exitCode === undefined ? '未知' : exitCode === 0 ? '0（正常退出）' : `${exitCode}（非零退出）`}`)
    } else if (kind === 'git_diff' && values) {
      const head = shortCommit(values.headCommit)
      const changed = Array.isArray(values.changedPaths) ? values.changedPaths.length : 0
      const clean = values.clean === true ? '工作区洁净' : '存在未提交改动'
      const judgeOk = values.judgePathsUnchanged === true ? '受保护路径未改动' : '受保护路径发生变动'
      detailLines.push([head ? `候选提交 ${head}` : '', `变更 ${changed} 个文件`, clean, judgeOk].filter(Boolean).join(' · '))
    } else if (kind === 'metric' && values) {
      detailLines.push(`指标 ${String(values.name ?? '')} = ${String(values.value ?? '')}`)
    } else if (kind === 'artifact' && values) {
      detailLines.push(`产物 ${String(values.name ?? '')}（版本 ${String(values.version ?? 1)}）`)
    } else if (kind === 'integration' && values) {
      const head = shortCommit(values.integratedHead)
      detailLines.push(`集成提交 ${head || '已更新'}${values.allChildrenIntegrated === true ? ' · 全部子事项已汇流' : ''}`)
    } else if (values) {
      detailLines.push(formatEvidenceValue(values))
    }
  } else if (event.type === 'case.claim_recorded' && payload) {
    if (typeof payload.summary === 'string' && payload.summary.trim()) {
      detailLines.push(payload.summary.trim())
    }
    const commit = shortCommit(payload.candidateCommit)
    if (commit) detailLines.push(`申报候选提交：${commit}`)
    if (Array.isArray(payload.findings)) {
      const parsedFindings: CaseClaimFinding[] = []
      for (const raw of payload.findings) {
        const obj = asObj(raw)
        if (!obj || typeof obj.message !== 'string') continue
        parsedFindings.push({
          path: typeof obj.path === 'string' ? obj.path : '',
          ...(typeof obj.line === 'number' ? { line: obj.line } : {}),
          message: obj.message,
        })
      }
      if (parsedFindings.length > 0) findings = parsedFindings
    }
  } else if (event.type === 'case.gate_evaluated' && payload) {
    const nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : ''
    const outcome = payload.outcome === 'pass' ? '通过' : '未通过'
    title = nodeId ? `门禁评估 · ${nodeId}` : '门禁规则评估'
    const seqs = Array.isArray(payload.factSeqs) ? payload.factSeqs.map((s) => `#${String(s)}`).join('、') : ''
    detailLines.push(`评估结果：${outcome}${seqs ? `（依据事实 ${seqs}）` : ''}`)
  } else if (event.type === 'case.decision_requested' && payload) {
    if (typeof payload.reason === 'string' && payload.reason.trim()) {
      detailLines.push(caseQueueReasonLabel(payload.reason))
    }
  } else if (event.type === 'case.decision_recorded' && payload) {
    const optionId = typeof payload.optionId === 'string' ? payload.optionId : ''
    const via = payload.via === 'feishu' ? '飞书卡片' : payload.via === 'web' ? '控制台' : '已验证通道'
    const comment = typeof payload.comment === 'string' && payload.comment.trim() ? ` · 备注：${payload.comment.trim()}` : ''
    detailLines.push(`通过${via}确认选项「${optionId || '已处理'}」${comment}`)
  } else if ((event.type === 'case.queued' || event.type === 'case.blocked' || event.type === 'case.canceled') && payload) {
    const reason = typeof payload.reason === 'string' ? caseQueueReasonLabel(payload.reason) : ''
    if (reason) detailLines.push(reason)
  } else if (event.type === 'case.retry_requested' && payload) {
    const rawReason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
    if (rawReason === 'merge_conflict') {
      detailLines.push('汇流存在代码冲突，已打回自动解冲突并重新验证')
    } else if (rawReason) {
      detailLines.push(caseQueueReasonLabel(rawReason))
    }
  } else if (event.type === 'case.signal_received' && payload) {
    if (typeof payload.summary === 'string' && payload.summary.trim()) {
      detailLines.push(payload.summary.trim())
    }
  } else if (event.type === 'case.candidate_pinned' && payload) {
    const head = shortCommit(payload.headCommit)
    if (head) detailLines.push(`候选提交：${head}`)
  } else if (event.type === 'case.base_pinned' && payload) {
    const base = shortCommit(payload.baseCommit)
    const branch = typeof payload.branch === 'string' ? payload.branch : ''
    detailLines.push([branch ? `分支 ${branch}` : '', base ? `基线 ${base}` : ''].filter(Boolean).join(' · '))
  } else if (event.type === 'case.merged_back' && payload) {
    const targetBranch =
      (typeof payload.targetBranch === 'string' && payload.targetBranch.trim()) ||
      (typeof payload.branch === 'string' && payload.branch.trim()) ||
      ''
    const head = shortCommit(payload.headCommit ?? payload.mergedBackCommit ?? payload.candidateCommit)
    const parts = [targetBranch ? `目标分支 ${targetBranch}` : '', head ? `提交 ${head}` : ''].filter(Boolean)
    if (parts.length > 0) detailLines.push(parts.join(' · '))
  } else if (event.type === 'case.created' && payload) {
    if (typeof payload.objective === 'string' && payload.objective.trim()) {
      detailLines.push(payload.objective.trim())
    }
  }

  const badgeLabel = category === 'fact' ? '平台事实' : category === 'claim' ? '智能体汇报' : '流程节点'
  const actorLabel = ACTOR_KIND_LABELS[event.actor.kind] ?? '系统'

  return {
    seq: event.seq,
    attempt: event.attempt,
    recordedAt: event.recordedAt,
    category,
    badgeLabel,
    title,
    detailLines,
    ...(findings ? { findings } : {}),
    actorLabel,
  }
}
