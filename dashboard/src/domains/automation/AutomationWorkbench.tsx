import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Menu, RefreshCw, Sparkles } from 'lucide-react'
import type { PlatformApi } from '@/api'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  UIButton,
} from '@/components/ui'
import { CaseDetailModal } from '@/case-detail-modal'
import { subscribeKernelHints } from '@/kernel-hints'
import type {
  AutomationDraft,
  AutomationInventoryItem,
  AutomationReleaseRecord,
  Case,
  CreateCaseInput,
  ScopeRef,
} from '@/kernel-contract'
import { useToast } from '@/toast'
import type { Machine, Project, ProjectDetail, Workspace } from '@/types'
import { Notice, SegmentedControl } from '@/ui'
import { errorMessage } from '@/use-platform'
import { AutomationConfigAgentModal } from './AutomationConfigAgentModal'
import { AutomationDraftsSection } from './AutomationDraftsSection'
import { AutomationReleasesSection } from './AutomationReleasesSection'
import { PersonalDelegationPanel } from './PersonalDelegationPanel'
import './automation-workbench.css'

type AutomationTab = 'releases' | 'drafts' | 'personal'

export type AutomationFocusScope = {
  scope?: ScopeRef
  nonce: number
}

export type AutomationWorkbenchProps = {
  api: PlatformApi
  active: boolean
  isAdmin?: boolean
  projects?: readonly Project[]
  machines?: readonly Machine[]
  projectDetails?: Readonly<Record<string, ProjectDetail>>
  focusScope?: AutomationFocusScope | null
  onOpenNavigation?: () => void
  onOpenSession?: (sessionId: string) => void
  onOpenCase?: (item: Case) => void
}

export const AutomationWorkbench = memo(function AutomationWorkbench({
  api,
  active,
  isAdmin = false,
  projects = [],
  machines: platformMachines = [],
  projectDetails,
  focusScope = null,
  onOpenNavigation,
  onOpenSession,
  onOpenCase,
}: AutomationWorkbenchProps) {
  const toast = useToast()
  const [tab, setTab] = useState<AutomationTab>('releases')
  const [scopeKey, setScopeKey] = useState<string>('personal')

  const [configVersion, setConfigVersion] = useState(0)
  const [discoveredScope, setDiscoveredScope] = useState<ScopeRef | null>(null)
  const [profiles, setProfiles] = useState<AutomationInventoryItem[]>([])
  const [protocols, setProtocols] = useState<AutomationInventoryItem[]>([])
  const [routes, setRoutes] = useState<AutomationInventoryItem[]>([])
  const [scripts, setScripts] = useState<AutomationInventoryItem[]>([])
  const [discoveredMachines, setDiscoveredMachines] = useState<AutomationInventoryItem[]>([])
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [workspacesLoading, setWorkspacesLoading] = useState(false)
  const [disabledKinds, setDisabledKinds] = useState<string[]>([])
  const [drafts, setDrafts] = useState<AutomationDraft[]>([])
  const [releases, setReleases] = useState<AutomationReleaseRecord[]>([])
  const [draftCursor, setDraftCursor] = useState('')
  const [releaseCursor, setReleaseCursor] = useState('')
  const reqSeqRef = useRef(0)
  const requestRef = useRef<AbortController | null>(null)
  const scopeRef = useRef<ScopeRef | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [inspectCase, setInspectCase] = useState<Case | null>(null)
  const [configAgentOpen, setConfigAgentOpen] = useState(false)

  const scopeOptions = useMemo(() => {
    const items: Array<{ value: string; label: string }> = [
      { value: 'personal', label: '个人空间' },
      ...projects.map((p) => ({ value: `project:${p.id}`, label: `项目 · ${p.name}` })),
    ]
    if (isAdmin) items.push({ value: 'system', label: '系统全局' })
    return items
  }, [projects, isAdmin])

  const effectiveScopeKey = scopeOptions.some((o) => o.value === scopeKey) ? scopeKey : 'personal'

  const activeScope: ScopeRef = useMemo(() => {
    if (effectiveScopeKey === 'system') return { scope: 'system' }
    if (effectiveScopeKey.startsWith('project:')) {
      return { scope: 'project', id: effectiveScopeKey.slice('project:'.length) }
    }
    return { scope: 'personal' }
  }, [effectiveScopeKey])

  const canPublish = useMemo(() => {
    if (activeScope.scope === 'personal') return true
    if (activeScope.scope === 'system') return isAdmin
    const proj = projects.find((p) => p.id === activeScope.id)
    return proj?.myRole === 'owner'
  }, [activeScope, isAdmin, projects])

  const loadScopeData = useCallback(
    async (more?: { tab: 'drafts' | 'releases'; cursor: string }) => {
      const sameScope = () => scopeRef.current?.scope === activeScope.scope && scopeRef.current.id === activeScope.id
      if (api.hasLegacyCredential || !sameScope()) return
      requestRef.current?.abort()
      const controller = new AbortController()
      requestRef.current = controller
      const { signal } = controller
      const seq = ++reqSeqRef.current
      const isCurrent = () => !signal.aborted && seq === reqSeqRef.current && sameScope()
      setLoading(true)
      setLoadError(null)
      const params = {
        scope: activeScope.scope,
        ...(activeScope.id ? { scopeId: activeScope.id } : {}),
      }
      try {
        if (more?.tab === 'drafts') {
          const page = await api.listAutomationDrafts({ ...params, limit: 50, cursor: more.cursor }, signal)
          if (!isCurrent()) return
          setDrafts((prev) => [...prev, ...page.items])
          setDraftCursor(page.nextCursor)
          return
        }
        if (more?.tab === 'releases') {
          const page = await api.listAutomationReleases({ ...params, limit: 50, cursor: more.cursor }, signal)
          if (!isCurrent()) return
          setReleases((prev) => [...prev, ...page.items])
          setReleaseCursor(page.nextCursor)
          return
        }
        const [profInv, protoInv, routeInv, draftRes, relRes] = await Promise.all([
          api.discoverAutomation({ ...params, kind: 'profiles' }, signal),
          api.discoverAutomation({ ...params, kind: 'protocols' }, signal),
          api.discoverAutomation({ ...params, kind: 'routes' }, signal),
          api.listAutomationDrafts({ ...params, limit: 50 }, signal),
          api.listAutomationReleases({ ...params, limit: 50 }, signal),
        ])
        if (!isCurrent()) return
        const [scriptsRes, machinesRes] = await Promise.allSettled([
          api.discoverAutomation({ ...params, kind: 'scripts' }, signal),
          api.discoverAutomation({ ...params, kind: 'machines' }, signal),
        ])
        if (!isCurrent()) return
        setConfigVersion(protoInv.configVersion)
        setDiscoveredScope(protoInv.scope)
        setProfiles(profInv.items)
        setProtocols(protoInv.items)
        setRoutes(routeInv.items)
        setScripts(scriptsRes.status === 'fulfilled' ? scriptsRes.value.items : [])
        setDiscoveredMachines(machinesRes.status === 'fulfilled' ? machinesRes.value.items : [])
        setDisabledKinds(protoInv.disabledKinds)
        setDrafts(draftRes.items)
        setReleases(relRes.items)
        setDraftCursor(draftRes.nextCursor)
        setReleaseCursor(relRes.nextCursor)
      } catch (caught) {
        if (isCurrent()) setLoadError(errorMessage(caught))
      } finally {
        if (isCurrent()) setLoading(false)
      }
    },
    [api, activeScope],
  )

  useEffect(() => {
    if (!focusScope?.scope) return
    if (focusScope.scope.scope === 'system' && isAdmin) {
      setScopeKey('system')
    } else if (focusScope.scope.scope === 'project' && focusScope.scope.id) {
      setScopeKey(`project:${focusScope.scope.id}`)
    } else {
      setScopeKey('personal')
    }
    setTab('releases')
  }, [focusScope?.nonce, focusScope?.scope, isAdmin])

  useEffect(() => {
    if (!active) return
    scopeRef.current = activeScope
    setConfigVersion(0)
    setDiscoveredScope(null)
    setProfiles([])
    setProtocols([])
    setRoutes([])
    setScripts([])
    setDiscoveredMachines([])
    setDisabledKinds([])
    setDrafts([])
    setReleases([])
    setDraftCursor('')
    setReleaseCursor('')
    void loadScopeData()
    return () => {
      scopeRef.current = null
      requestRef.current?.abort()
    }
  }, [active, activeScope, loadScopeData])

  useEffect(() => {
    if (!active || activeScope.scope !== 'project' || !activeScope.id || api.hasLegacyCredential || typeof api.listWorkspaces !== 'function') {
      setWorkspaces([])
      setWorkspacesLoading(false)
      return
    }
    const controller = new AbortController()
    setWorkspaces([])
    setWorkspacesLoading(true)
    void api
      .listWorkspaces({ projectId: activeScope.id }, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setWorkspaces(list)
      })
      .catch(() => {
        if (!controller.signal.aborted) setWorkspaces([])
      })
      .finally(() => {
        if (!controller.signal.aborted) setWorkspacesLoading(false)
      })
    return () => controller.abort()
  }, [active, activeScope.scope, activeScope.id, api])

  useEffect(() => {
    if (!active) return
    return subscribeKernelHints((batch) => {
      if (batch.reconnect || batch.hints.some((hint) => hint.kind === 'draft')) {
        void loadScopeData()
      }
    })
  }, [active, loadScopeData])

  const handleRollback = useCallback(
    async (targetVersion: number) => {
      const res = await api.rollbackAutomation({
        scope: activeScope,
        expectedVersion: configVersion,
        targetVersion,
      })
      toast.success(`已回滚并发布新版本 v${res.version}`)
      await loadScopeData()
    },
    [api, activeScope, configVersion, loadScopeData, toast],
  )

  const handleDecideDraft = useCallback(
    async (draft: AutomationDraft, optionId: 'approve' | 'reject') => {
      await api.decideAutomationDraft(draft.draftId, {
        candidateHash: draft.candidateHash,
        expectedVersion: draft.baseVersion,
        optionId,
      })
      toast.success(optionId === 'approve' ? '已批准草案并发布生效' : '已拒绝该配置草案')
      await loadScopeData()
    },
    [api, loadScopeData, toast],
  )

  const handleRunProtocol = useCallback(
    async (input: CreateCaseInput) => {
      const created = await api.createCase(input)
      toast.success(`已触发事项「${created.title}」(${created.id})`)
      return created
    },
    [api, toast],
  )

  const handleOpenCase = useCallback(
    (item: Case) => {
      if (onOpenCase) {
        onOpenCase(item)
      } else {
        setInspectCase(item)
      }
    },
    [onOpenCase],
  )

  const templateScope: ScopeRef = useMemo(() => {
    const target = activeScope.scope === 'personal' && api.currentUser?.id
      ? { scope: 'personal' as const, id: api.currentUser.id }
      : activeScope
    return discoveredScope?.scope === target.scope && discoveredScope.id === target.id ? discoveredScope : target
  }, [activeScope, discoveredScope, api.currentUser?.id])

  const cursor = tab === 'drafts' ? draftCursor : releaseCursor

  return (
    <div className="automation-shell">
      <header className="automation-header">
        <div className="automation-header-left">
          {onOpenNavigation ? (
            <UIButton
              type="button"
              variant="ghost"
              size="icon-sm"
              className="module-context-toggle"
              aria-label="打开配置导航"
              onClick={onOpenNavigation}
            >
              <Menu size={16} />
            </UIButton>
          ) : null}
          <h1>自动化配置</h1>
          {tab !== 'personal' ? (
            <Select value={effectiveScopeKey} onValueChange={setScopeKey}>
              <SelectTrigger size="sm" aria-label="配置作用域" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {scopeOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
        <div className="automation-header-actions">
          {onOpenSession && !api.hasLegacyCredential ? (
            <UIButton
              type="button"
              variant="default"
              size="sm"
              onClick={() => setConfigAgentOpen(true)}
            >
              <Sparkles size={13} aria-hidden="true" />
              用 Agent 对话配置
            </UIButton>
          ) : null}
          <SegmentedControl<AutomationTab>
            ariaLabel="自动化视图切换"
            size="sm"
            value={tab}
            options={[
              { value: 'releases', label: '已发布与历史' },
              { value: 'drafts', label: '草案审批' },
              { value: 'personal', label: '个人委派' },
            ]}
            onChange={setTab}
          />
          {tab !== 'personal' ? (
            <UIButton
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="刷新自动化配置"
              disabled={loading}
              onClick={() => void loadScopeData()}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
            </UIButton>
          ) : null}
        </div>
      </header>

      <div className="automation-scroll">
        <div className="automation-inner">
          {tab !== 'personal' && loadError ? (
            <Notice tone="error">
              <span>加载自动化配置失败：{loadError}</span>
              <UIButton type="button" variant="ghost" size="sm" onClick={() => void loadScopeData()}>重试</UIButton>
            </Notice>
          ) : null}

          {tab === 'releases' ? (
            <AutomationReleasesSection
              key={effectiveScopeKey}
              scope={activeScope}
              configVersion={configVersion}
              profiles={profiles}
              protocols={protocols}
              routes={routes}
              scripts={scripts}
              machines={discoveredMachines}
              workspaces={workspaces}
              workspacesLoading={workspacesLoading}
              disabledKinds={disabledKinds}
              releases={releases}
              canPublish={canPublish}
              loading={loading}
              onRollback={handleRollback}
              onRunProtocol={typeof api.createCase === 'function' ? handleRunProtocol : undefined}
              onOpenCase={handleOpenCase}
            />
          ) : tab === 'drafts' ? (
            <AutomationDraftsSection
              key={effectiveScopeKey}
              scope={templateScope}
              configVersion={configVersion}
              drafts={drafts}
              scripts={scripts}
              machines={discoveredMachines}
              canPublish={canPublish}
              loading={loading}
              onInspectDraft={(id) => api.getAutomationDraft(id)}
              onDecideDraft={handleDecideDraft}
              onValidate={(changes) =>
                api.validateAutomation({ scope: activeScope, baseVersion: configVersion, changes })
              }
              onDryRun={(input) =>
                api.dryRunAutomation({ scope: activeScope, baseVersion: configVersion, ...input })
              }
              onApply={async (changes) => {
                const created = await api.applyAutomation({
                  scope: activeScope,
                  baseVersion: configVersion,
                  changes,
                })
                toast.success('已创建待审批配置草案')
                await loadScopeData()
                return created
              }}
            />
          ) : (
            <PersonalDelegationPanel api={api} active={active} onOpenSession={onOpenSession} />
          )}
          {tab !== 'personal' && cursor ? (
            <UIButton type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void loadScopeData({ tab, cursor })}>
              加载更多
            </UIButton>
          ) : null}
        </div>
      </div>

      {configAgentOpen && onOpenSession && !api.hasLegacyCredential ? (
        <AutomationConfigAgentModal
          api={api}
          scope={activeScope}
          projects={projects}
          discoveredMachines={discoveredMachines}
          platformMachines={platformMachines}
          workspaces={workspaces}
          projectDetails={projectDetails}
          onCreated={onOpenSession}
          onClose={() => setConfigAgentOpen(false)}
        />
      ) : null}

      {inspectCase ? (
        <CaseDetailModal
          caseId={inspectCase.id}
          initialCase={inspectCase}
          onLoadDetail={(id, signal) => api.getCase(id, signal)}
          onLoadEvents={(id, afterSeq, signal) => api.listCaseEvents(id, { afterSeq, limit: 100 }, signal)}
          onDecide={(id, input) => api.decideCase(id, input)}
          onRetry={(id, reason) => api.retryCase(id, reason)}
          onCancel={(id, reason) => api.cancelCase(id, reason)}
          onTakeover={(id) => api.takeoverCase(id)}
          onOpenSession={onOpenSession}
          onClose={() => setInspectCase(null)}
        />
      ) : null}
    </div>
  )
})
