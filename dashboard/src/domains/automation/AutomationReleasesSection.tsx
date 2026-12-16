import { memo, useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Bot, ExternalLink, FileCode2, GitBranch, Monitor, Play, RotateCcw, Workflow } from 'lucide-react'
import {
  Badge,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  UIButton,
} from '@/components/ui'
import { caseStatusBadgeVariant, caseStatusLabel } from '@/case-detail-modal'
import { FormField } from '@/form-controls'
import type {
  AutomationInventoryItem,
  AutomationReleaseRecord,
  Case,
  CreateCaseInput,
  ScopeRef,
} from '@/kernel-contract'
import {
  extractMachineAttributes,
  extractProtocolAttributes,
  extractScriptAttributes,
  protocolAutonomyLabels,
} from '@/kernel-contract'
import { scriptCasePurposeCompactLabels } from '@/script-contract'
import type { Workspace } from '@/workspace-contract'
import { ConfirmDialog, Modal, Notice, PresenceDot, time } from '@/ui'
import { errorMessage } from '@/use-platform'

const NO_WORKSPACE = '__none__'

export type AutomationReleasesSectionProps = {
  scope: ScopeRef
  configVersion: number
  profiles: readonly AutomationInventoryItem[]
  protocols: readonly AutomationInventoryItem[]
  routes: readonly AutomationInventoryItem[]
  scripts?: readonly AutomationInventoryItem[]
  machines?: readonly AutomationInventoryItem[]
  workspaces?: readonly Workspace[]
  workspacesLoading?: boolean
  disabledKinds: readonly string[]
  releases: readonly AutomationReleaseRecord[]
  canPublish: boolean
  loading: boolean
  onRollback: (targetVersion: number) => Promise<void>
  onRunProtocol?: (input: CreateCaseInput) => Promise<Case>
  onOpenCase?: (item: Case) => void
}

function autonomyTooltip(autonomy?: string): string | undefined {
  if (autonomy === 'L0' || autonomy === 'L1' || autonomy === 'L2') {
    return protocolAutonomyLabels[autonomy]
  }
  return autonomy
}

export const AutomationReleasesSection = memo(function AutomationReleasesSection({
  scope,
  configVersion,
  profiles,
  protocols,
  routes,
  scripts = [],
  machines = [],
  workspaces = [],
  workspacesLoading = false,
  disabledKinds,
  releases,
  canPublish,
  loading,
  onRollback,
  onRunProtocol,
  onOpenCase,
}: AutomationReleasesSectionProps) {
  const runFormId = useId()
  const [rollbackTarget, setRollbackTarget] = useState<AutomationReleaseRecord | null>(null)
  const [rollingBack, setRollingBack] = useState(false)
  const [rollbackError, setRollbackError] = useState<string | null>(null)

  const [runTarget, setRunTarget] = useState<AutomationInventoryItem | null>(null)
  const [runTitle, setRunTitle] = useState('')
  const [runObjective, setRunObjective] = useState('')
  const [runWorkspaceId, setRunWorkspaceId] = useState(NO_WORKSPACE)
  const [runningCase, setRunningCase] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [lastCreatedCase, setLastCreatedCase] = useState<Case | null>(null)

  const disabledSet = new Set(disabledKinds)
  const usableWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.status === 'ready' && !ws.needsRebuild),
    [workspaces],
  )

  const richMachines = useMemo(
    () =>
      machines
        .map((item) => ({ item, attrs: extractMachineAttributes(item.attributes) }))
        .filter(
          ({ attrs }) =>
            attrs.online !== undefined ||
            Boolean(attrs.os) ||
            attrs.caseLabels.length > 0 ||
            attrs.harnesses.length > 0,
        ),
    [machines],
  )

  const enabledScripts = useMemo(
    () =>
      scripts
        .map((item) => ({ item, attrs: extractScriptAttributes(item.attributes) }))
        .filter(({ attrs }) => Boolean(attrs.casePurpose) || attrs.caseMetrics.length > 0),
    [scripts],
  )

  const runTargetAttrs = runTarget ? extractProtocolAttributes(runTarget.attributes) : {}
  const runRequiresWorkspace = scope.scope === 'project' && runTargetAttrs.requiresWorkspace === true

  function openRunModal(protocol: AutomationInventoryItem) {
    const attrs = extractProtocolAttributes(protocol.attributes)
    const defaultWs =
      scope.scope === 'project' && attrs.requiresWorkspace
        ? (usableWorkspaces.find((ws) => ws.isDefault)?.id ?? usableWorkspaces[0]?.id ?? NO_WORKSPACE)
        : NO_WORKSPACE
    setRunTarget(protocol)
    setRunTitle('')
    setRunObjective('')
    setRunWorkspaceId(defaultWs)
    setRunError(null)
  }

  async function submitRunProtocol(event: FormEvent) {
    event.preventDefault()
    if (!runTarget || !onRunProtocol || runningCase) return
    const trimmedTitle = runTitle.trim()
    const trimmedObjective = runObjective.trim()
    if (!trimmedTitle || !trimmedObjective) {
      setRunError('请填写事项标题与任务目标。')
      return
    }
    const effectiveWorkspaceId =
      scope.scope === 'project' && usableWorkspaces.some((ws) => ws.id === runWorkspaceId)
        ? runWorkspaceId
        : undefined
    if (runRequiresWorkspace && !effectiveWorkspaceId) {
      setRunError('该协议需要绑定项目工作区，请先选择工作区。')
      return
    }
    setRunningCase(true)
    setRunError(null)
    try {
      const created = await onRunProtocol({
        scope,
        protocolId: runTarget.id,
        title: trimmedTitle,
        objective: trimmedObjective,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      })
      setRunTarget(null)
      setLastCreatedCase(created)
    } catch (caught) {
      setRunError(errorMessage(caught))
    } finally {
      setRunningCase(false)
    }
  }

  async function confirmRollback() {
    if (!rollbackTarget || rollingBack) return
    setRollingBack(true)
    setRollbackError(null)
    try {
      await onRollback(rollbackTarget.version)
      setRollbackTarget(null)
    } catch (caught) {
      setRollbackError(errorMessage(caught))
    } finally {
      setRollingBack(false)
    }
  }

  return (
    <>
      <section className="automation-section" aria-label="已发布自动化配置">
        <div className="automation-section-head">
          <h2>当前生效配置</h2>
          <span className="text-xs text-muted-foreground">
            {configVersion > 0 ? `当前版本 v${configVersion}` : '尚未发布配置版本'}
          </span>
        </div>

        {lastCreatedCase ? (
          <Notice tone="info">
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span>已触发事项</span>
                <span className="font-medium text-foreground">{lastCreatedCase.title}</span>
                <span className="mono text-muted-foreground">{lastCreatedCase.id}</span>
                <Badge variant={caseStatusBadgeVariant(lastCreatedCase.status)}>
                  {caseStatusLabel(lastCreatedCase.status)}
                </Badge>
              </div>
              {onOpenCase ? (
                <UIButton
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenCase(lastCreatedCase)}
                >
                  <ExternalLink size={12} />查看事项详情
                </UIButton>
              ) : null}
            </div>
          </Notice>
        ) : null}

        <div className="automation-inventory-grid">
          {!disabledSet.has('profiles') ? (
            <div className="automation-panel">
              <div className="automation-panel-body">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <Bot size={14} aria-hidden="true" />岗位模板
                  </span>
                  <Badge variant="secondary">{profiles.length}</Badge>
                </div>
                {profiles.length > 0 ? (
                  <div className="grid gap-1.5">
                    {profiles.map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium text-foreground">{item.name}</span>
                        {item.version ? <span className="text-muted-foreground">v{item.version}</span> : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="muted-note">暂无已发布岗位模板</p>
                )}
              </div>
            </div>
          ) : null}

          {!disabledSet.has('protocols') ? (
            <div className="automation-panel">
              <div className="automation-panel-body">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <Workflow size={14} aria-hidden="true" />自动化协议
                  </span>
                  <Badge variant="secondary">{protocols.length}</Badge>
                </div>
                {protocols.length > 0 ? (
                  <div className="grid gap-2">
                    {protocols.map((item) => {
                      const attrs = extractProtocolAttributes(item.attributes)
                      return (
                        <div key={item.id} className="automation-protocol-item">
                          <div className="automation-protocol-main">
                            <span className="truncate text-xs font-medium text-foreground">
                              {item.name || item.id}
                            </span>
                            <div className="flex flex-wrap items-center gap-1">
                              {item.version ? (
                                <span className="text-[11px] text-muted-foreground">v{item.version}</span>
                              ) : null}
                              {attrs.autonomy ? (
                                <Badge variant="secondary" title={autonomyTooltip(attrs.autonomy)}>
                                  {attrs.autonomy}
                                </Badge>
                              ) : null}
                              {attrs.requiresWorkspace ? (
                                <Badge variant="outline">需工作区</Badge>
                              ) : null}
                            </div>
                          </div>
                          {onRunProtocol ? (
                            <UIButton
                              type="button"
                              variant="outline"
                              size="xs"
                              aria-label={`立即运行 ${item.name || item.id}`}
                              onClick={() => openRunModal(item)}
                            >
                              <Play size={11} />立即运行
                            </UIButton>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="muted-note">暂无已发布协议</p>
                )}
              </div>
            </div>
          ) : null}

          {!disabledSet.has('routes') ? (
            <div className="automation-panel">
              <div className="automation-panel-body">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <GitBranch size={14} aria-hidden="true" />触发路由
                  </span>
                  <Badge variant="secondary">{routes.length}</Badge>
                </div>
                {routes.length > 0 ? (
                  <div className="grid gap-1.5">
                    {routes.map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium text-foreground">{item.name || item.id}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="muted-note">暂无已发布触发路由</p>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {richMachines.length > 0 || enabledScripts.length > 0 ? (
        <section className="automation-section" aria-label="可用自动化资产摘要">
          <div className="automation-section-head">
            <h2>可用执行环境与脚本</h2>
          </div>
          <div className="automation-discover-grid">
            {richMachines.length > 0 ? (
              <div className="automation-panel">
                <div className="automation-panel-body">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                      <Monitor size={14} aria-hidden="true" />机器节点
                    </span>
                    <Badge variant="secondary">{richMachines.length}</Badge>
                  </div>
                  <div className="grid gap-2">
                    {richMachines.map(({ item, attrs }) => (
                      <div key={item.id} className="automation-asset-item">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
                            {attrs.online !== undefined ? (
                              <PresenceDot online={attrs.online} label={attrs.online ? '在线' : '离线'} />
                            ) : null}
                            <span className="truncate">{item.name || item.id}</span>
                          </span>
                          {attrs.os ? <Badge variant="secondary">{attrs.os}</Badge> : null}
                        </div>
                        {attrs.harnesses.length > 0 || attrs.caseLabels.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                            {attrs.harnesses.length > 0 ? (
                              <span>引擎：{attrs.harnesses.join(' / ')}</span>
                            ) : null}
                            {attrs.caseLabels.map((label) => (
                              <span key={label} className="automation-mini-tag mono">
                                {label}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}

            {enabledScripts.length > 0 ? (
              <div className="automation-panel">
                <div className="automation-panel-body">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                      <FileCode2 size={14} aria-hidden="true" />已开放自动化脚本
                    </span>
                    <Badge variant="secondary">{enabledScripts.length}</Badge>
                  </div>
                  <div className="grid gap-2">
                    {enabledScripts.map(({ item, attrs }) => (
                      <div key={item.id} className="automation-asset-item">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-foreground">
                            {item.name || item.id}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {item.version ? (
                              <span className="text-[11px] text-muted-foreground">v{item.version}</span>
                            ) : null}
                            {attrs.casePurpose ? (
                              <Badge variant="outline">
                                {scriptCasePurposeCompactLabels[attrs.casePurpose]}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                        {attrs.caseMetrics.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                            <span>指标：</span>
                            {attrs.caseMetrics.map((metric) => (
                              <span key={metric} className="automation-mini-tag mono">
                                {metric}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="automation-section" aria-label="发布历史与版本回滚">
        <div className="automation-section-head">
          <h2>发布历史</h2>
        </div>
        {rollbackError ? <Notice tone="error">{rollbackError}</Notice> : null}
        <div className="automation-panel">
          {loading && releases.length === 0 ? (
            <div className="automation-panel-body">
              <p className="muted-note" role="status">正在加载发布历史…</p>
            </div>
          ) : releases.length > 0 ? (
            <div className="automation-divided-list" role="list" aria-label="发布版本列表">
              {releases.map((rel) => {
                const isCurrent = rel.version === configVersion
                const profileCount = Object.keys(rel.manifest.profiles).length
                const protocolCount = Object.keys(rel.manifest.protocols).length
                const routeCount = Object.keys(rel.manifest.routes).length
                return (
                  <div key={rel.version} role="listitem" className="automation-row">
                    <div className="automation-row-main">
                      <div className="automation-row-title">
                        <span>版本 v{rel.version}</span>
                        {isCurrent ? <Badge variant="success">当前生效</Badge> : null}
                        {rel.rollbackOf !== undefined && rel.rollbackOf !== null ? (
                          <Badge variant="outline">回滚自 v{rel.rollbackOf}</Badge>
                        ) : null}
                      </div>
                      <span className="automation-row-sub">
                        {profileCount} 个岗位模板 · {protocolCount} 条协议 · {routeCount} 条触发路由
                        {rel.recordedAt ? ` · 发布于 ${time(rel.recordedAt)}` : ''}
                      </span>
                    </div>
                    <div className="automation-row-actions">
                      {canPublish && !isCurrent ? (
                        <UIButton
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={rollingBack}
                          onClick={() => {
                            setRollbackError(null)
                            setRollbackTarget(rel)
                          }}
                        >
                          <RotateCcw size={13} />回滚到此版本
                        </UIButton>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="automation-panel-body">
              <p className="muted-note">当前空间暂无配置发布记录。</p>
            </div>
          )}
        </div>
      </section>

      {runTarget ? (
        <Modal
          title={`立即运行 · ${runTarget.name || runTarget.id}`}
          close={() => {
            if (!runningCase) setRunTarget(null)
          }}
          preventClose={runningCase}
        >
          <form className="dialog-body" onSubmit={(event) => void submitRunProtocol(event)}>
            {runError ? <Notice tone="error">{runError}</Notice> : null}
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="mono text-foreground">{runTarget.id}</span>
              {runTarget.version ? <span>v{runTarget.version}</span> : null}
              {runTargetAttrs.autonomy ? (
                <Badge variant="secondary">{runTargetAttrs.autonomy}</Badge>
              ) : null}
              {runRequiresWorkspace ? <Badge variant="outline">需工作区</Badge> : null}
            </div>

            <FormField label="事项标题" htmlFor={`${runFormId}-title`} required>
              <Input
                id={`${runFormId}-title`}
                autoFocus
                maxLength={120}
                placeholder="例如：排查服务慢查询并输出诊断结论"
                value={runTitle}
                disabled={runningCase}
                onChange={(event) => {
                  setRunTitle(event.target.value)
                  setRunError(null)
                }}
              />
            </FormField>

            <FormField label="任务目标" htmlFor={`${runFormId}-objective`} required>
              <Textarea
                id={`${runFormId}-objective`}
                rows={3}
                placeholder="描述希望该协议本次执行的具体目标与验收关注点…"
                value={runObjective}
                disabled={runningCase}
                onChange={(event) => {
                  setRunObjective(event.target.value)
                  setRunError(null)
                }}
              />
            </FormField>

            {scope.scope === 'project' && (usableWorkspaces.length > 0 || workspacesLoading || runRequiresWorkspace) ? (
              <FormField
                label={runRequiresWorkspace ? '目标工作区' : '目标工作区（选填）'}
                required={runRequiresWorkspace}
              >
                {workspacesLoading ? (
                  <p className="muted-note" role="status">正在加载项目工作区…</p>
                ) : usableWorkspaces.length > 0 ? (
                  <div className="grid gap-1">
                    <Select
                      value={runWorkspaceId}
                      disabled={runningCase}
                      onValueChange={(value) => {
                        setRunWorkspaceId(value)
                        setRunError(null)
                      }}
                    >
                      <SelectTrigger aria-label="运行目标工作区">
                        <SelectValue placeholder="选择工作区" />
                      </SelectTrigger>
                      <SelectContent>
                        {!runRequiresWorkspace ? (
                          <SelectItem value={NO_WORKSPACE}>不指定工作区</SelectItem>
                        ) : null}
                        {usableWorkspaces.map((ws) => (
                          <SelectItem key={ws.id} value={ws.id}>
                            {ws.name}
                            {ws.branchName ? ` (${ws.branchName})` : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {runRequiresWorkspace ? (
                      <p className="muted-note">该协议需要绑定项目工作区才能执行。</p>
                    ) : null}
                  </div>
                ) : (
                  <Notice tone="warning">该项目尚未创建可用工作区，请先在项目中创建工作区后再运行。</Notice>
                )}
              </FormField>
            ) : null}

            <div className="dialog-actions">
              <UIButton type="button" variant="ghost" disabled={runningCase} onClick={() => setRunTarget(null)}>
                取消
              </UIButton>
              <UIButton
                type="submit"
                variant="default"
                disabled={runningCase || (runRequiresWorkspace && scope.scope === 'project' && usableWorkspaces.length === 0)}
              >
                <Play size={13} />
                {runningCase ? '启动中…' : '立即运行'}
              </UIButton>
            </div>
          </form>
        </Modal>
      ) : null}

      <ConfirmDialog
        open={Boolean(rollbackTarget)}
        title={rollbackTarget ? `回滚至配置版本 v${rollbackTarget.version}？` : '确认回滚配置？'}
        description="回滚会生成一个新的发布版本并原子恢复该版本的触发路由，正在运行中的后台事项会继续按原有快照执行。"
        confirmLabel="确认回滚"
        busyLabel="正在回滚…"
        busy={rollingBack}
        onCancel={() => { if (!rollingBack) setRollbackTarget(null) }}
        onConfirm={() => void confirmRollback()}
      />
    </>
  )
})
