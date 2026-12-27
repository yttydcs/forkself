import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlatformApi } from './api'
import type { CloudSkillDetail, CloudSkillLimits, CloudSkillSummary } from './cloud-skill-contract'
import { CloudSkillWorkbench } from './cloud-skills-workbench'
import { AutomationWorkbench } from './domains/automation/AutomationWorkbench'
import type { AutomationFocusScope } from './domains/automation/AutomationWorkbench'
import { ConfigurationCollapsedRail, ConfigurationTree } from './configuration-tree'
import type { ConfigurationTreeSelection, ConfigurationView } from './configuration-tree'
import { ConfigurationVariablesPanel } from './configuration-variables'
import type { VariablePrefill } from './configuration-variables'
import type { ConfigurationVariablesResponse } from './configuration-variables-contract'
import { builtinPluginGroups } from './plugin-catalog'
import { configurationCategory } from './resource-contract'
import type { Configuration, ConfigurationCategory } from './resource-contract'
import { LibraryWorkspace } from './resource-library'
import { SectionRail } from './section-rail'
import { SessionGrantsPanel, type SaveResidentPermissions } from './session-grants-panel'
import type { ResidentManagementContext } from './resident-management'
import { SubscriptionAccounts } from './subscription-accounts'
import { SystemPluginsPanel } from './system-plugins-panel'
import { SystemSettingsPanel } from './system-settings-panel'
import { EnsureToastProvider } from './toast'
import type { Machine, Project, ProjectDetail, ScopeRef, Session, SessionEvent, SystemSettings } from './types'
import { DiscardConfirmDialog, Modal } from './ui'
import { errorMessage } from './use-platform'
import './private-profiles.css'

function sameSelection(left: ConfigurationTreeSelection, right: ConfigurationTreeSelection) {
  if (left.kind !== right.kind) return false
  if (!('category' in left) || !('category' in right)) return true
  return left.category === right.category && (left.kind !== 'configuration' || right.kind !== 'configuration' || left.id === right.id)
}

function isAdminPage(target: ConfigurationTreeSelection | null) {
  return target?.kind === 'system' || target?.kind === 'plugins'
}

export type ConfigurationFocusTarget = {
  kind: 'automation'
  scope?: ScopeRef
  nonce: number
}

type Props = {
  api: PlatformApi
  active: boolean
  machines: Machine[]
  sessions: Session[]
  events: Readonly<Record<string, SessionEvent[]>>
  onDirtyChange: (dirty: boolean) => void
  enableCloudSkills?: boolean
  isAdmin?: boolean
  projects?: readonly Project[]
  projectDetails?: Readonly<Record<string, ProjectDetail>>
  focusTarget?: ConfigurationFocusTarget | null
  onOpenSession?: (sessionId: string) => void
  onCloudSkillsChanged?: (skills: CloudSkillSummary[]) => void
  onSystemSettingsChanged?: (settings: SystemSettings) => void
  onSaveResidentPermissions?: SaveResidentPermissions
  residentManagement?: ResidentManagementContext
}

const skillRoot = { kind: 'category', category: 'skill' } as const
const emptyCloudSkills: readonly CloudSkillSummary[] = []
const pluginTypeNames = builtinPluginGroups.filter(group => group.entries.length).map(group => group.name)

export function ConfigurationWorkspace({ api, active, machines, sessions, events, onDirtyChange, enableCloudSkills = false, isAdmin = false, projects, focusTarget = null, onCloudSkillsChanged, onSystemSettingsChanged, onSaveResidentPermissions, residentManagement }: Props) {
  const [selection, setSelection] = useState<ConfigurationTreeSelection>({ kind: 'category', category: 'skill' })
  const [lastView, setLastView] = useState<ConfigurationView>({ kind: 'category', category: 'skill' })
  const [configurations, setConfigurations] = useState<Configuration[]>([])
  const [variablesData, setVariablesData] = useState<ConfigurationVariablesResponse | null>(null)
  const [variablePrefill, setVariablePrefill] = useState<VariablePrefill | null>(null)
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<ConfigurationCategory>>(() => new Set(['skill']))
  const [libraryDirty, setLibraryDirty] = useState(false)
  const [libraryBusy, setLibraryBusy] = useState(false)
  const [cloudDirty, setCloudDirty] = useState(false)
  const [cloudBusy, setCloudBusy] = useState(false)
  const [cloudCreating, setCloudCreating] = useState(false)
  const [cloudDrawer, setCloudDrawer] = useState(false)
  const [cloudActivated, setCloudActivated] = useState(active)
  const [cloudCatalog, setCloudCatalog] = useState<{ identity: string; skills: CloudSkillSummary[]; limits: CloudSkillLimits } | null>(null)
  const [cloudError, setCloudError] = useState<string | null>(null)
  const [cloudRevision, setCloudRevision] = useState(0)
  const [variablesDirty, setVariablesDirty] = useState(false)
  const [variablesBusy, setVariablesBusy] = useState(false)
  const [subscriptionDirty, setSubscriptionDirty] = useState(false)
  const [subscriptionBusy, setSubscriptionBusy] = useState(false)
  const [systemDirty, setSystemDirty] = useState(false)
  const [systemBusy, setSystemBusy] = useState(false)
  const [grantsBusy, setGrantsBusy] = useState(false)
  const [pending, setPending] = useState<ConfigurationTreeSelection | null>(null)
  const [reset, setReset] = useState(0)
  const [variablesReset, setVariablesReset] = useState(0)
  const [subscriptionReset, setSubscriptionReset] = useState(0)
  const [systemReset, setSystemReset] = useState(0)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pendingSearchFocusRef = useRef(false)
  const markLibraryDirty = useCallback((dirty: boolean) => setLibraryDirty(dirty), [])
  const markVariablesDirty = useCallback((dirty: boolean) => setVariablesDirty(dirty), [])
  const markSubscriptionDirty = useCallback((dirty: boolean) => setSubscriptionDirty(dirty), [])
  const markSystemDirty = useCallback((dirty: boolean) => setSystemDirty(dirty), [])
  const toggleRailCollapse = useCallback(() => setRailCollapsed(current => !current), [])
  const expandAndFocusSearch = useCallback(() => {
    pendingSearchFocusRef.current = true
    setRailCollapsed(false)
  }, [])
  useEffect(() => {
    if (!railCollapsed && pendingSearchFocusRef.current) {
      pendingSearchFocusRef.current = false
      searchInputRef.current?.focus({ preventScroll: true })
    }
  }, [railCollapsed])
  const expand = useCallback((category: ConfigurationCategory, open: boolean) => setExpanded(current => { const next = new Set(current); if (open) next.add(category); else next.delete(category); return next }), [])
  const saved = useCallback((entry: Configuration) => { const next: ConfigurationView = { kind: 'configuration', category: configurationCategory(entry), id: entry.id }; setSelection(next); setLastView(next); setExpanded(current => new Set([...current, next.category])) }, [])
  const handleVariablesChange = useCallback((next: ConfigurationVariablesResponse) => setVariablesData(next), [])
  useEffect(() => { setVariablesData(null); setVariablePrefill(null) }, [api.identityKey])
  const identity = api.identityKey
  const catalog = cloudCatalog?.identity === identity ? cloudCatalog : null
  const cloudSkills = catalog?.skills ?? emptyCloudSkills
  const publishCloudSkills = useCallback((result: { skills: CloudSkillSummary[]; limits: CloudSkillLimits }) => {
    if (api.identityKey !== identity) return
    setCloudCatalog({ ...result, identity })
    onCloudSkillsChanged?.(result.skills)
  }, [api, identity, onCloudSkillsChanged])
  useEffect(() => { if (active && enableCloudSkills) setCloudActivated(true); if (!active) setCloudDrawer(false) }, [active, enableCloudSkills])
  useEffect(() => {
    if (!enableCloudSkills || !cloudActivated) return
    const controller = new AbortController()
    setCloudError(null)
    void api.cloudSkills(controller.signal).then(result => {
      if (!controller.signal.aborted) publishCloudSkills(result)
    }).catch(caught => {
      if (!controller.signal.aborted) setCloudError(errorMessage(caught))
    })
    return () => controller.abort()
  }, [api, enableCloudSkills, cloudActivated, cloudRevision, publishCloudSkills])
  const canAccessSystem = isAdmin && !api.hasLegacyCredential && api.accountVerified && Boolean(api.currentUser?.isSiteAdmin)
  useEffect(() => {
    if (canAccessSystem) return
    if (isAdminPage(selection)) {
      setSelection(lastView)
      setSystemDirty(false)
      setSystemBusy(false)
      setCloudDrawer(false)
    }
    if (isAdminPage(selection) || isAdminPage(pending)) setPending(null)
  }, [canAccessSystem, selection, pending, lastView])
  const dirty = libraryDirty || variablesDirty || subscriptionDirty || cloudDirty || (canAccessSystem && systemDirty)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])
  const navigationBusy = libraryBusy || variablesBusy || subscriptionBusy || cloudBusy || grantsBusy || (canAccessSystem && systemBusy)
  const includeSessionGrants = !api.hasLegacyCredential && Boolean(api.currentUser)
  function change(next: ConfigurationTreeSelection, discard = false) {
    if (navigationBusy && !discard) return
    if (isAdminPage(next) && !canAccessSystem) return
    if (next.kind === 'session-grants' && !includeSessionGrants) return
    setCloudDrawer(false)
    const same = sameSelection(next, selection)
    if (same && !cloudCreating) return
    if (dirty && !discard) { setPending(next); return }
    if (discard || same) {
      if (selection.kind === 'subscriptions') {
        setSubscriptionReset(value => value + 1)
      } else if (selection.kind === 'variables') {
        setVariablesReset(value => value + 1)
      } else if (selection.kind === 'system') {
        setSystemReset(value => value + 1)
      } else if ('category' in selection) {
        if (!('category' in next)) setLastView(current => ({ kind: 'category', category: current.category }))
        setReset(value => value + 1)
      }
    }
    setSelection(next)
    if ('category' in next) { setLastView(next); expand(next.category, true) }
    setPending(null)
  }
  const [automationFocusScope, setAutomationFocusScope] = useState<AutomationFocusScope | null>(null)
  const lastFocusNonceRef = useRef<number | null>(null)
  useEffect(() => {
    if (!focusTarget || focusTarget.nonce === lastFocusNonceRef.current) return
    lastFocusNonceRef.current = focusTarget.nonce
    if (focusTarget.kind === 'automation' && !api.hasLegacyCredential) {
      setAutomationFocusScope({ scope: focusTarget.scope, nonce: focusTarget.nonce })
      setSelection((current) => {
        if (current.kind === 'automation') return current
        if (dirty) {
          setPending({ kind: 'automation' })
          return current
        }
        return { kind: 'automation' }
      })
    }
  }, [focusTarget, api.hasLegacyCredential, dirty])

  const openVariables = useCallback((prefill?: { name: string; secret: boolean }) => {
    if (prefill) setVariablePrefill({ ...prefill, nonce: Date.now() })
    setSelection(current => {
      if (current.kind === 'variables') return current
      if (dirty) {
        setPending({ kind: 'variables' })
        return current
      }
      return { kind: 'variables' }
    })
  }, [dirty])
  const automation = !api.hasLegacyCredential && selection.kind === 'automation'
  const sessionGrants = includeSessionGrants && selection.kind === 'session-grants'
  const subscriptions = selection.kind === 'subscriptions'
  const variables = selection.kind === 'variables'
  const system = canAccessSystem && selection.kind === 'system'
  const plugins = canAccessSystem && selection.kind === 'plugins'
  const libraryVisible = !automation && !sessionGrants && !subscriptions && !variables && !system && !plugins
  const cloudVisible = enableCloudSkills && libraryVisible && lastView.category === 'skill'
  function cloudSaved(entry: CloudSkillDetail) {
    if (!catalog) return
    const { files, ...fields } = entry
    const summary = { ...fields, files: files.map(({ path, size, sha256, executable, isText }) => ({ path, size, sha256, executable, isText })) }
    publishCloudSkills({ limits: catalog.limits, skills: [summary, ...cloudSkills.filter(skill => skill.id !== entry.id)] })
    const next: ConfigurationView = { kind: 'configuration', category: 'skill', id: entry.id }
    setSelection(next)
    setLastView(next)
    expand('skill', true)
  }
  function cloudDeleted(id: string) {
    if (!catalog) return
    publishCloudSkills({ limits: catalog.limits, skills: cloudSkills.filter(skill => skill.id !== id) })
    if (lastView.kind === 'configuration' && lastView.id === id) change(skillRoot, true)
  }
  function cloudSkillsReplaced(nextSkills: CloudSkillSummary[]) {
    if (!catalog) return
    publishCloudSkills({ limits: catalog.limits, skills: nextSkills })
  }
  const renderNavigation = (isCurrent: boolean) => (
    <ConfigurationTree
      entries={configurations}
      cloudSkills={enableCloudSkills ? cloudSkills : undefined}
      selection={selection}
      filter={filter}
      onFilterChange={setFilter}
      expanded={expanded}
      onExpandedChange={expand}
      onSelect={change}
      disabled={navigationBusy}
      includeAutomation={!api.hasLegacyCredential}
      includeSessionGrants={includeSessionGrants}
      includeSystem={canAccessSystem}
      pluginTypeNames={pluginTypeNames}
      searchInputRef={isCurrent ? searchInputRef : undefined}
    />
  )
  const collapsedNavigation = (
    <ConfigurationCollapsedRail
      selection={selection}
      onSelect={change}
      onExpandSearch={expandAndFocusSearch}
      disabled={navigationBusy}
      includeAutomation={!api.hasLegacyCredential}
      includeSessionGrants={includeSessionGrants}
      includeSystem={canAccessSystem}
    />
  )
  return <EnsureToastProvider>
    <div className="configuration-module-content" hidden={!libraryVisible || cloudVisible}><LibraryWorkspace api={api} kind="configuration" active={active && libraryVisible} machines={machines} sessions={sessions} events={events} configurationView={enableCloudSkills && lastView.category === 'skill' ? skillRoot : lastView} configurationFilter={filter} onConfigurationNavigate={change} onConfigurationSaved={saved} onConfigurationsChange={setConfigurations} configurationVariables={variablesData} onConfigurationVariablesChange={handleVariablesChange} onOpenVariables={openVariables} onBusyChange={setLibraryBusy} reset={reset} navigation={renderNavigation(libraryVisible && !cloudVisible)} railCollapsed={railCollapsed} onToggleRailCollapse={toggleRailCollapse} collapsedNavigation={collapsedNavigation} onDirtyChange={markLibraryDirty} /></div>
    {cloudVisible ? <div className="configuration-module-content">
      <SectionRail ariaLabel="配置分类" className="library-context" collapsed={railCollapsed} onToggleCollapse={toggleRailCollapse} collapsedContent={collapsedNavigation}>
        {renderNavigation(true)}
      </SectionRail>
      <CloudSkillWorkbench key={`${identity}:${reset}`} api={api} active={active} machines={machines} skills={cloudSkills} limits={catalog?.limits} listError={cloudError} onRetryList={() => setCloudRevision(value => value + 1)} filter={filter} projects={projects} selectedId={lastView.kind === 'configuration' ? lastView.id : undefined} onSelect={(id, discard) => change(id ? { kind: 'configuration', category: 'skill', id } : skillRoot, discard)} onSaved={cloudSaved} onSkillsReplaced={cloudSkillsReplaced} onDeleted={cloudDeleted} onDirtyChange={setCloudDirty} onBusyChange={setCloudBusy} onCreatingChange={setCloudCreating} onOpenNavigation={() => setCloudDrawer(true)} />
      {cloudDrawer && active ? <Modal title="配置分类" className="workspace-drawer" dismissOnBackdrop close={() => setCloudDrawer(false)}>
        <SectionRail ariaLabel="配置分类" mobile>{renderNavigation(false)}</SectionRail>
      </Modal> : null}
    </div> : null}
    {automation || sessionGrants || plugins ? (
      <div className="configuration-module-content">
        <SectionRail ariaLabel="配置分类" className="library-context" collapsed={railCollapsed} onToggleCollapse={toggleRailCollapse} collapsedContent={collapsedNavigation}>
          {renderNavigation(true)}
        </SectionRail>
        {plugins ? (
          <SystemPluginsPanel key={identity} onOpenNavigation={() => setCloudDrawer(true)} />
        ) : sessionGrants ? (
          <SessionGrantsPanel key={identity} api={api} projects={projects} active={active} isAdmin={isAdmin}
            onSaveResidentPermissions={onSaveResidentPermissions}
            residentManagement={residentManagement}
            onOpenNavigation={() => setCloudDrawer(true)} onBusyChange={setGrantsBusy} />
        ) : <AutomationWorkbench
          api={api}
          active={active && automation}
          isAdmin={isAdmin}
          projects={projects}
          focusScope={automationFocusScope}
          onOpenNavigation={() => setCloudDrawer(true)}
        />}
        {cloudDrawer && active ? (
          <Modal title="配置分类" className="workspace-drawer" dismissOnBackdrop close={() => setCloudDrawer(false)}>
            <SectionRail ariaLabel="配置分类" mobile>{renderNavigation(false)}</SectionRail>
          </Modal>
        ) : null}
      </div>
    ) : null}
    <div className="configuration-module-content" hidden={!variables}><ConfigurationVariablesPanel key={variablesReset} api={api} active={active && variables} machines={machines} navigation={renderNavigation(variables)} railCollapsed={railCollapsed} onToggleRailCollapse={toggleRailCollapse} collapsedNavigation={collapsedNavigation} prefill={variablePrefill} onPrefillHandled={() => setVariablePrefill(null)} onVariablesChange={handleVariablesChange} onDirtyChange={markVariablesDirty} onBusyChange={setVariablesBusy} /></div>
    <div className="configuration-module-content" hidden={!subscriptions}><SubscriptionAccounts key={subscriptionReset} api={api} active={active && subscriptions} navigation={renderNavigation(subscriptions)} railCollapsed={railCollapsed} onToggleRailCollapse={toggleRailCollapse} collapsedNavigation={collapsedNavigation} machines={machines} onDirtyChange={markSubscriptionDirty} onBusyChange={setSubscriptionBusy} /></div>
    {canAccessSystem ? <div className="configuration-module-content" hidden={!system}><SystemSettingsPanel key={systemReset} api={api} active={active && system} navigation={renderNavigation(system)} railCollapsed={railCollapsed} onToggleRailCollapse={toggleRailCollapse} collapsedNavigation={collapsedNavigation} onSettingsChanged={onSystemSettingsChanged} onDirtyChange={markSystemDirty} onBusyChange={setSystemBusy} /></div> : null}
    <DiscardConfirmDialog
      open={Boolean(pending && active)}
      title="放弃未保存的修改？"
      description="切换页面将丢失当前未保存的修改。"
      confirmLabel="放弃并切换"
      onCancel={() => { setPending(null); setVariablePrefill(null) }}
      onConfirm={() => { if (pending) change(pending, true) }}
    />
  </EnsureToastProvider>
}
