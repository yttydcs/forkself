import { memo, useId, useState } from 'react'
import { CheckCircle2, Eye, FlaskConical, Play, Send, ShieldCheck, Sparkles, XCircle } from 'lucide-react'
import { ApiError } from '@/api'
import { Badge, Textarea, UIButton } from '@/components/ui'
import type {
  AutomationChangeSet,
  AutomationDraft,
  AutomationDraftDetail,
  AutomationDryRunInput,
  AutomationInventoryItem,
  AutomationSimulation,
  AutomationValidation,
  ScopeRef,
} from '@/kernel-contract'
import { automationDraftStatusLabels } from '@/kernel-contract'
import { Modal, Notice } from '@/ui'
import { errorMessage } from '@/use-platform'
import {
  BUILTIN_AUTOMATION_TEMPLATES,
  buildBuiltinAutomationTemplate,
} from './automation-templates'
import type { BuiltinAutomationTemplateId } from './automation-templates'

export type AutomationDraftsSectionProps = {
  scope: ScopeRef
  configVersion: number
  drafts: readonly AutomationDraft[]
  scripts?: readonly AutomationInventoryItem[]
  machines?: readonly AutomationInventoryItem[]
  canPublish: boolean
  loading: boolean
  onInspectDraft: (draftId: string) => Promise<AutomationDraftDetail>
  onDecideDraft: (draft: AutomationDraft, optionId: 'approve' | 'reject') => Promise<void>
  onValidate: (changes: AutomationChangeSet) => Promise<AutomationValidation>
  onDryRun: (input: Omit<AutomationDryRunInput, 'scope' | 'baseVersion'>) => Promise<AutomationSimulation>
  onApply: (changes: AutomationChangeSet) => Promise<AutomationDraft>
}

const DEFAULT_CHANGES_TEMPLATE = JSON.stringify(
  {
    profiles: [],
    protocols: [],
    routes: [],
  },
  null,
  2,
)

const DEFAULT_SIM_EVENTS_TEMPLATE = JSON.stringify(
  [
    {
      eventId: 'sim_ev_1',
      eventType: 'alert.fired',
      recordedAt: new Date().toISOString(),
      sourceId: 'src_demo',
      severity: 'error',
    },
  ],
  null,
  2,
)

function draftStatusVariant(status: AutomationDraft['status']): 'warning' | 'success' | 'secondary' {
  if (status === 'pending') return 'warning'
  if (status === 'approved') return 'success'
  return 'secondary'
}

export const AutomationDraftsSection = memo(function AutomationDraftsSection({
  scope,
  configVersion,
  drafts,
  scripts = [],
  machines = [],
  canPublish,
  loading,
  onInspectDraft,
  onDecideDraft,
  onValidate,
  onDryRun,
  onApply,
}: AutomationDraftsSectionProps) {
  const changesInputId = useId()
  const simEventsId = useId()
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [staleNotice, setStaleNotice] = useState<string | null>(null)
  const [detailDraft, setDetailDraft] = useState<AutomationDraftDetail | null>(null)
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null)

  const [workbenchOpen, setWorkbenchOpen] = useState(false)
  const [changesJson, setChangesJson] = useState(DEFAULT_CHANGES_TEMPLATE)
  const [simEventsJson, setSimEventsJson] = useState(DEFAULT_SIM_EVENTS_TEMPLATE)
  const [activeTemplateId, setActiveTemplateId] = useState<BuiltinAutomationTemplateId | null>(null)
  const [templateHint, setTemplateHint] = useState<string | null>(null)
  const [validation, setValidation] = useState<AutomationValidation | null>(null)
  const [simulation, setSimulation] = useState<AutomationSimulation | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)

  function applyBuiltinTemplate(templateId: BuiltinAutomationTemplateId) {
    const built = buildBuiltinAutomationTemplate(templateId, { scope, machines, scripts })
    setChangesJson(JSON.stringify(built.changes, null, 2))
    setActiveTemplateId(templateId)
    setTemplateHint(built.hint ?? null)
    setPreviewError(null)
    setValidation(null)
    setSimulation(null)
  }

  function parseChangesJson(): AutomationChangeSet | null {
    try {
      const parsed: unknown = JSON.parse(changesJson)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setPreviewError('配置变更 JSON 必须是一个对象。')
        return null
      }
      return parsed as AutomationChangeSet
    } catch {
      setPreviewError('配置变更 JSON 格式无效，请检查括号与引号。')
      return null
    }
  }

  async function handleDecide(draft: AutomationDraft, optionId: 'approve' | 'reject') {
    if (busyKey) return
    setBusyKey(`${draft.draftId}:${optionId}`)
    setActionError(null)
    setStaleNotice(null)
    try {
      await onDecideDraft(draft, optionId)
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409 && caught.code === 'CONFIG_VERSION_STALE') {
        setStaleNotice('当前空间配置版本已更新，该草案基于旧基线，无法直接批准，请重新起草。')
      } else {
        setActionError(errorMessage(caught))
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleOpenDetail(draftId: string) {
    setLoadingDetailId(draftId)
    setActionError(null)
    try {
      const detail = await onInspectDraft(draftId)
      setDetailDraft(detail)
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setLoadingDetailId(null)
    }
  }

  async function handleRunValidate() {
    const changes = parseChangesJson()
    if (!changes || busyKey) return
    setBusyKey('validate')
    setPreviewError(null)
    try {
      const res = await onValidate(changes)
      setValidation(res)
    } catch (caught) {
      setPreviewError(errorMessage(caught))
    } finally {
      setBusyKey(null)
    }
  }

  async function handleRunDryRun() {
    const changes = parseChangesJson()
    if (!changes || busyKey) return
    let events: unknown
    try {
      events = JSON.parse(simEventsJson)
      if (!Array.isArray(events)) {
        setPreviewError('模拟触发事件必须为 JSON 数组。')
        return
      }
    } catch {
      setPreviewError('模拟触发事件 JSON 格式无效。')
      return
    }
    setBusyKey('dry-run')
    setPreviewError(null)
    try {
      const res = await onDryRun({
        changes,
        simulation: { events: events as NonNullable<AutomationDryRunInput['simulation']>['events'] },
      })
      setSimulation(res)
    } catch (caught) {
      setPreviewError(errorMessage(caught))
    } finally {
      setBusyKey(null)
    }
  }

  async function handleApplyDraft() {
    const changes = parseChangesJson()
    if (!changes || busyKey) return
    setBusyKey('apply')
    setPreviewError(null)
    try {
      await onApply(changes)
      setWorkbenchOpen(false)
      setValidation(null)
      setSimulation(null)
    } catch (caught) {
      setPreviewError(errorMessage(caught))
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <>
      <section className="automation-section" aria-label="自动化配置草案审批">
        <div className="automation-section-head">
          <h2>配置草案与审批</h2>
          <UIButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setPreviewError(null)
              setWorkbenchOpen((open) => !open)
            }}
          >
            <FlaskConical size={13} />
            {workbenchOpen ? '收起校验与预演' : '校验与预演新草案'}
          </UIButton>
        </div>

        {staleNotice ? <Notice tone="warning">{staleNotice}</Notice> : null}
        {actionError ? <Notice tone="error">{actionError}</Notice> : null}

        {workbenchOpen ? (
          <div className="automation-panel" role="region" aria-label="配置校验与预演工作台">
            <div className="automation-panel-body">
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <Sparkles size={13} aria-hidden="true" />
                    内置模板（点击一键填入，可继续手动微调）
                  </span>
                </div>
                <div className="automation-template-grid" role="group" aria-label="内置自动化模板">
                  {BUILTIN_AUTOMATION_TEMPLATES.map((tpl) => {
                    const selected = activeTemplateId === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        disabled={Boolean(busyKey)}
                        className={`automation-template-card${selected ? ' is-selected' : ''}`}
                        onClick={() => applyBuiltinTemplate(tpl.id)}
                      >
                        <span className="automation-template-title">{tpl.title}</span>
                        <span className="automation-template-flow mono">{tpl.flow}</span>
                        <span className="automation-template-desc">{tpl.description}</span>
                      </button>
                    )
                  })}
                </div>
                {templateHint ? <Notice tone="info">{templateHint}</Notice> : null}
              </div>

              {previewError ? <Notice tone="error">{previewError}</Notice> : null}
              <div className="grid gap-1.5">
                <label htmlFor={changesInputId} className="text-xs font-medium text-muted-foreground">
                  变更集内容（基于当前版本 v{configVersion}）
                </label>
                <Textarea
                  id={changesInputId}
                  rows={10}
                  className="font-mono text-xs"
                  disabled={Boolean(busyKey)}
                  value={changesJson}
                  onChange={(event) => {
                    setChangesJson(event.target.value)
                    setPreviewError(null)
                  }}
                />
              </div>

              <div className="grid gap-1.5">
                <label htmlFor={simEventsId} className="text-xs font-medium text-muted-foreground">
                  模拟触发事件（用于无副作用预演）
                </label>
                <Textarea
                  id={simEventsId}
                  rows={4}
                  className="font-mono text-xs"
                  disabled={Boolean(busyKey)}
                  value={simEventsJson}
                  onChange={(event) => {
                    setSimEventsJson(event.target.value)
                    setPreviewError(null)
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <UIButton
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={Boolean(busyKey)}
                  onClick={() => void handleRunValidate()}
                >
                  <ShieldCheck size={13} />
                  {busyKey === 'validate' ? '校验中…' : '运行校验'}
                </UIButton>
                <UIButton
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={Boolean(busyKey)}
                  onClick={() => void handleRunDryRun()}
                >
                  <Play size={13} />
                  {busyKey === 'dry-run' ? '预演中…' : '模拟预演'}
                </UIButton>
                <UIButton
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={Boolean(busyKey)}
                  onClick={() => void handleApplyDraft()}
                >
                  <Send size={13} />
                  {busyKey === 'apply' ? '提交中…' : '提交为待审批草案'}
                </UIButton>
              </div>

              {validation ? (
                <div className="grid gap-2 rounded-lg bg-surface-subtle p-3" role="region" aria-label="校验结果">
                  <div className="flex items-center gap-2">
                    <Badge variant={validation.valid ? 'success' : 'destructive'}>
                      {validation.valid ? '校验通过' : '存在配置问题'}
                    </Badge>
                    {validation.summary.changes.length > 0 ? (
                      <span className="text-xs text-muted-foreground">
                        {validation.summary.changes.join('、')}
                      </span>
                    ) : null}
                  </div>
                  {validation.issues.length > 0 ? (
                    <ul className="automation-summary-list">
                      {validation.issues.map((issue, idx) => (
                        <li key={`${issue.path}-${idx}`}>
                          {issue.path ? <span className="mono">{issue.path}：</span> : null}
                          {issue.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              {simulation ? (
                <div className="grid gap-2 rounded-lg bg-surface-subtle p-3" role="region" aria-label="预演结果">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-foreground">
                    <Badge variant="pill">模拟预演</Badge>
                    <span>命中事件 {simulation.matched} 条</span>
                    <span>·</span>
                    <span>预计新建事项 {simulation.created} 项</span>
                    <span>·</span>
                    <span>合并事件 {simulation.merged} 条</span>
                  </div>
                  {simulation.stops.length > 0 ? (
                    <ul className="automation-summary-list">
                      {simulation.stops.map((stop, idx) => (
                        <li key={`${stop.caseId}-${stop.nodeId}-${idx}`}>
                          节点 {stop.nodeId || '入口'} 停靠：
                          {stop.kind === 'missing_outcome' ? '等待外部脚本或审批结果' : stop.kind}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="automation-panel">
          {loading && drafts.length === 0 ? (
            <div className="automation-panel-body">
              <p className="muted-note" role="status">正在加载配置草案…</p>
            </div>
          ) : drafts.length > 0 ? (
            <div className="automation-divided-list" role="list" aria-label="配置草案列表">
              {drafts.map((draft) => {
                const isPending = draft.status === 'pending'
                const summaryTitle = draft.summaryCard.changes.length > 0
                  ? draft.summaryCard.changes.join('；')
                  : '自动化配置变更草案'
                return (
                  <div key={draft.draftId} role="listitem" className="automation-row">
                    <div className="automation-row-main">
                      <div className="automation-row-title">
                        <span>{summaryTitle}</span>
                        <Badge variant={draftStatusVariant(draft.status)}>
                          {automationDraftStatusLabels[draft.status]}
                        </Badge>
                      </div>
                      <span className="automation-row-sub">
                        基线版本 v{draft.baseVersion}
                        {draft.summaryCard.triggers.length > 0 ? ` · 触发：${draft.summaryCard.triggers.join('、')}` : ''}
                        {draft.summaryCard.effects.length > 0 ? ` · 影响：${draft.summaryCard.effects.join('、')}` : ''}
                      </span>
                    </div>
                    <div className="automation-row-actions">
                      <UIButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={Boolean(busyKey) || loadingDetailId === draft.draftId}
                        onClick={() => void handleOpenDetail(draft.draftId)}
                      >
                        <Eye size={13} />
                        {loadingDetailId === draft.draftId ? '加载中…' : '查看详情'}
                      </UIButton>
                      {isPending && canPublish ? (
                        <>
                          <UIButton
                            type="button"
                            variant="default"
                            size="sm"
                            disabled={Boolean(busyKey)}
                            onClick={() => void handleDecide(draft, 'approve')}
                          >
                            <CheckCircle2 size={13} />
                            {busyKey === `${draft.draftId}:approve` ? '发布中…' : '批准发布'}
                          </UIButton>
                          <UIButton
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={Boolean(busyKey)}
                            onClick={() => void handleDecide(draft, 'reject')}
                          >
                            <XCircle size={13} />
                            {busyKey === `${draft.draftId}:reject` ? '处理中…' : '拒绝'}
                          </UIButton>
                        </>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="automation-panel-body">
              <p className="muted-note">当前空间暂无配置草案。</p>
            </div>
          )}
        </div>
      </section>

      {detailDraft ? (
        <Modal title="配置草案详情" wide close={() => setDetailDraft(null)}>
          <div className="dialog-body">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={draftStatusVariant(detailDraft.status)}>
                {automationDraftStatusLabels[detailDraft.status]}
              </Badge>
              <span className="text-xs text-muted-foreground">基线版本 v{detailDraft.baseVersion}</span>
            </div>
            {detailDraft.summaryCard.changes.length > 0 ? (
              <div className="grid gap-1">
                <strong className="text-xs text-muted-foreground">变更清单</strong>
                <ul className="automation-summary-list">
                  {detailDraft.summaryCard.changes.map((line, idx) => (
                    <li key={`chg-${idx}`}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {detailDraft.summaryCard.triggers.length > 0 ? (
              <div className="grid gap-1">
                <strong className="text-xs text-muted-foreground">触发范围</strong>
                <ul className="automation-summary-list">
                  {detailDraft.summaryCard.triggers.map((line, idx) => (
                    <li key={`trg-${idx}`}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {detailDraft.summaryCard.effects.length > 0 ? (
              <div className="grid gap-1">
                <strong className="text-xs text-muted-foreground">可能影响</strong>
                <ul className="automation-summary-list">
                  {detailDraft.summaryCard.effects.map((line, idx) => (
                    <li key={`eff-${idx}`}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="grid gap-1">
              <strong className="text-xs text-muted-foreground">候选配置快照</strong>
              <pre className="automation-code-box mono">{JSON.stringify(detailDraft.candidate, null, 2)}</pre>
            </div>
          </div>
        </Modal>
      ) : null}
    </>
  )
})
