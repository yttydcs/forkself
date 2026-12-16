import { useEffect, useMemo, useState } from 'react'
import { GitBranch, RefreshCw } from 'lucide-react'
import { Badge, UIButton } from '@/components/ui'
import { CaseDetailModal, caseStatusBadgeVariant, caseStatusLabel } from './case-detail-modal'
import { subscribeKernelHints } from './kernel-hints'
import type {
  Case,
  CaseActionResult,
  CaseDetailResponse,
  CaseEventsResponse,
  CaseMergeBackResult,
  CaseTakeoverResult,
  DecideCaseInput,
} from './types'
import { caseQueueReasonLabel, isTerminalCaseStatus } from './types'
import { Notice, SegmentedControl, time } from './ui'
import './resident-agents.css'

export { CaseDetailModal, caseStatusBadgeVariant, caseStatusLabel } from './case-detail-modal'
export type { CaseDetailModalProps } from './case-detail-modal'

type FilterMode = 'active' | 'finished'

export type CaseLedgerPanelProps = {
  onOpenCase?: (id: string) => void
  cases: readonly Case[]
  loading?: boolean
  error?: string | null
  canDecide?: boolean
  onRefresh?: () => void
  onLoadCaseDetail?: (caseId: string, signal?: AbortSignal) => Promise<CaseDetailResponse>
  onLoadCaseEvents?: (caseId: string, afterSeq: number, signal?: AbortSignal) => Promise<CaseEventsResponse>
  onDecideCase?: (caseId: string, input: DecideCaseInput) => Promise<CaseActionResult>
  onRetryCase?: (caseId: string, reason: string) => Promise<CaseActionResult>
  onCancelCase?: (caseId: string, reason: string) => Promise<CaseActionResult>
  onTakeoverCase?: (caseId: string) => Promise<CaseTakeoverResult>
  onMergeBackCase?: (caseId: string, strategy?: 'ff' | 'merge') => Promise<CaseMergeBackResult>
  onOpenSession?: (sessionId: string) => void
  onCaseUpdated?: (updated: Case) => void
}

export function CaseLedgerPanel({
  cases,
  onOpenCase,
  loading = false,
  error = null,
  canDecide = true,
  onRefresh,
  onLoadCaseDetail,
  onLoadCaseEvents,
  onDecideCase,
  onRetryCase,
  onCancelCase,
  onTakeoverCase,
  onMergeBackCase,
  onOpenSession,
  onCaseUpdated,
}: CaseLedgerPanelProps) {
  const [filter, setFilter] = useState<FilterMode>('active')
  const [selectedCase, setSelectedCase] = useState<Case | null>(null)

  useEffect(() => {
    if (!onRefresh || onOpenCase) return
    return subscribeKernelHints((batch) => {
      if (batch.reconnect || batch.hints.some((hint) => hint.kind === 'case')) {
        onRefresh()
      }
    })
  }, [onRefresh, onOpenCase])

  const activeCases = useMemo(() => cases.filter((c) => !isTerminalCaseStatus(c.status)), [cases])
  const finishedCases = useMemo(() => cases.filter((c) => isTerminalCaseStatus(c.status)), [cases])
  const visibleCases = filter === 'active' ? activeCases : finishedCases

  return (
    <section className="management-section" aria-label="后台事项">
      <div className="management-section-head">
        <div className="section-title-group">
          <h3>后台事项</h3>
        </div>
        <div className="row-actions">
          <SegmentedControl<FilterMode>
            ariaLabel="事项状态筛选"
            size="sm"
            value={filter}
            options={[
              { value: 'active', label: '进行中' },
              { value: 'finished', label: '已结束' },
            ]}
            onChange={setFilter}
          />
          {onRefresh ? (
            <UIButton
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="刷新事项列表"
              title="刷新事项列表"
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
            </UIButton>
          ) : null}
        </div>
      </div>

      {error ? (
        <Notice tone="error">
          <span>加载事项列表失败：{error}</span>
          {onRefresh ? <UIButton type="button" variant="ghost" size="sm" onClick={onRefresh}>重试</UIButton> : null}
        </Notice>
      ) : null}

      {loading && cases.length === 0 ? (
        <div className="project-empty-card">
          <p className="muted-note" role="status">正在加载项目事项…</p>
        </div>
      ) : visibleCases.length > 0 ? (
        <div className="case-ledger-list" role="list" aria-label="事项列表">
          {visibleCases.map((item) => {
            const queueText = caseQueueReasonLabel(item.queueReason)
            return (
              <button
                key={item.id}
                type="button"
                role="listitem"
                className="case-ledger-row"
                onClick={() => onOpenCase ? onOpenCase(item.id) : setSelectedCase(item)}
              >
                <div className="case-ledger-main">
                  <div className="case-ledger-title-row">
                    <span className="case-ledger-title">{item.title}</span>
                    <Badge variant={caseStatusBadgeVariant(item.status)}>{caseStatusLabel(item.status)}</Badge>
                    {item.parentCaseId ? (
                      <Badge variant="outline">
                        <GitBranch size={10} aria-hidden="true" />子事项
                      </Badge>
                    ) : null}
                  </div>
                  {queueText ? <span className="case-ledger-summary">{queueText}</span> : null}
                </div>
                <div className="case-ledger-meta">
                  {item.nodeId ? <span>{item.nodeId}</span> : null}
                  {item.nodeId ? <span>·</span> : null}
                  <span>第 {item.attempt} 轮</span>
                  <span>·</span>
                  <time>{item.updatedAt ? time(item.updatedAt) : '刚刚'}</time>
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="project-empty-card">
          <p className="muted-note">
            {filter === 'active'
              ? '当前没有进行中的后台事项。在对话中点击「转后台处理」或发布触发路由协议后，事项会集中汇总在这里。'
              : '暂无已结束的后台事项。'}
          </p>
        </div>
      )}

      {selectedCase ? (
        <CaseDetailModal
          caseId={selectedCase.id}
          initialCase={selectedCase}
          canDecide={canDecide}
          onLoadDetail={onLoadCaseDetail}
          onLoadEvents={onLoadCaseEvents}
          onDecide={onDecideCase}
          onRetry={onRetryCase}
          onCancel={onCancelCase}
          onTakeover={onTakeoverCase}
          onMergeBack={onMergeBackCase}
          onOpenSession={onOpenSession}
          onCaseUpdated={(updated) => {
            setSelectedCase((prev) => (prev && prev.id === updated.id ? updated : prev))
            onCaseUpdated?.(updated)
          }}
          onClose={() => setSelectedCase(null)}
        />
      ) : null}
    </section>
  )
}
