import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { Archive, Download, File, FolderOpen, Image, Menu, Plus, RefreshCw, Save, Search, SendToBack, Trash2, Upload } from 'lucide-react'
import { ConfigurationIcon } from './configuration-icon'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import type { Asset, Configuration, ConfigurationCategory, ConfigurationInput, LibraryLimits } from './resource-contract'
import { configurationCategory, configurationCategoryConfigLabel, configurationCategoryLabels } from './resource-contract'
import { ConfigurationCollapsedRail, ConfigurationTree } from './configuration-tree'
import type { ConfigurationView } from './configuration-tree'
import { ConfigurationFields, emptyConfiguration, validateConfiguration } from './configuration-fields'
import type { ConfigurationVariablesResponse } from './configuration-variables-contract'
import { ConfigurationCreateDialog } from './configuration-create'
import { FormField } from './form-controls'
import { ImageViewer } from './image-viewer'
import { NavTree, NavTreeItem } from './nav-tree'
import { RailSearch, SectionRail } from './section-rail'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine, Session, SessionEvent } from './types'
import { ResourceSync } from './resource-sync'
import type { SavedSyncReceipt } from './resource-sync'
import { ConfigurationSyncPolicyPanel } from './configuration-sync-policy'
import type { ManualSyncTarget } from './configuration-sync-policy'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, time } from './ui'
import { SelectControl } from './select-control'
import { errorMessage } from './use-platform'
import './resource-library.css'

type Entry = Asset | Configuration
type Props = {
  api: PlatformApi
  kind: 'assets' | 'configuration'
  active: boolean
  machines: Machine[]
  sessions: Session[]
  events: Readonly<Record<string, SessionEvent[]>>
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
  category?: ConfigurationCategory
  reset?: number
  navigation?: ReactNode
  railCollapsed?: boolean
  onToggleRailCollapse?: () => void
  collapsedNavigation?: ReactNode
  configurationView?: ConfigurationView
  configurationFilter?: string
  onConfigurationNavigate?: (view: ConfigurationView, discard?: boolean) => void
  onConfigurationSaved?: (entry: Configuration) => void
  onConfigurationsChange?: (entries: Configuration[]) => void
  configurationVariables?: ConfigurationVariablesResponse | null
  onConfigurationVariablesChange?: (data: ConfigurationVariablesResponse) => void
  onOpenVariables?: (prefill?: { name: string; secret: boolean }) => void
}

function lastUserIndex(values: readonly SessionEvent[]): number { for (let index = values.length - 1; index >= 0; index--) if (values[index].type === 'user_message') return index; return -1 }
function isAsset(value: Entry): value is Asset { return 'mediaType' in value }
function sizeLabel(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB` }
function formatLabel(entry: Configuration): string { return entry.kind === 'skill' ? 'Markdown' : entry.kind === 'json' ? 'JSON' : entry.filename.toLowerCase().endsWith('.md') ? 'Markdown' : '文本' }
function entryIcon(entry: Entry) { return isAsset(entry) ? entry.previewable ? <Image size={16} /> : <File size={16} /> : <ConfigurationIcon category={configurationCategory(entry)} size={16} /> }
function download(blob: Blob, filename: string) { const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
async function encodeFile(file: Blob): Promise<string> { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('无法读取文件，请重新选择。')); reader.onload = () => { const value = reader.result; if (typeof value !== 'string' || !value.includes(',')) reject(new Error('文件编码失败。')); else resolve(value.slice(value.indexOf(',') + 1)) }; reader.readAsDataURL(file) }) }

export function LibraryWorkspace(props: Props) {
  return (
    <EnsureToastProvider>
      <LibraryWorkspaceContent {...props} />
    </EnsureToastProvider>
  )
}

function LibraryWorkspaceContent({
  api,
  kind,
  active,
  machines,
  sessions,
  events,
  onDirtyChange,
  onBusyChange,
  category,
  reset,
  navigation,
  railCollapsed,
  onToggleRailCollapse,
  collapsedNavigation,
  configurationView,
  configurationFilter,
  onConfigurationNavigate,
  onConfigurationSaved,
  onConfigurationsChange,
  configurationVariables,
  onConfigurationVariablesChange,
  onOpenVariables,
}: Props) {
  const toast = useToast()
  const assets = kind === 'assets'
  const title = assets ? '资产' : '配置'
  const [hasActivated, setHasActivated] = useState(active)
  const [entries, setEntries] = useState<Entry[]>([])
  const [limits, setLimits] = useState<LibraryLimits | null>(null)
  const [revision, setRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [localCategory, setLocalCategory] = useState<ConfigurationCategory>(category ?? 'skill')
  const [expanded, setExpanded] = useState<ReadonlySet<ConfigurationCategory>>(() => new Set([category ?? 'skill']))
  const [pendingCategory, setPendingCategory] = useState<ConfigurationCategory | null>(null)
  const [loading, setLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailRevision, setDetailRevision] = useState(0)
  const [draftVersion, setDraftVersion] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [draft, setDraft] = useState<ConfigurationInput>(() => emptyConfiguration())
  const [dirty, setDirty] = useState(false)
  const [createCategory, setCreateCategory] = useState<ConfigurationCategory | null>(null)
  const [createDirty, setCreateDirty] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [detailTab, setDetailTab] = useState<'content' | 'sync'>('content')
  const [pendingSelection, setPendingSelection] = useState<string | null | undefined>(undefined)
  const [deleteEntry, setDeleteEntry] = useState<Entry | null>(null)
  const [rename, setRename] = useState<string | null>(null)
  const [archive, setArchive] = useState<{ name: string; content: string; sessionId: string } | null>(null)
  const [discardArchive, setDiscardArchive] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [localRailCollapsed, setLocalRailCollapsed] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pendingSearchFocusRef = useRef(false)
  const effectiveRailCollapsed = railCollapsed ?? localRailCollapsed
  const toggleRailCollapse = useCallback(() => {
    if (onToggleRailCollapse) onToggleRailCollapse()
    else setLocalRailCollapsed(current => !current)
  }, [onToggleRailCollapse])
  const expandAndFocusSearch = useCallback(() => {
    pendingSearchFocusRef.current = true
    if (onToggleRailCollapse) {
      if (effectiveRailCollapsed) onToggleRailCollapse()
    } else {
      setLocalRailCollapsed(false)
    }
  }, [effectiveRailCollapsed, onToggleRailCollapse])
  useEffect(() => {
    if (!effectiveRailCollapsed && pendingSearchFocusRef.current) {
      pendingSearchFocusRef.current = false
      searchInputRef.current?.focus({ preventScroll: true })
    }
  }, [effectiveRailCollapsed])
  const [syncConfiguration, setSyncConfiguration] = useState<Configuration | null>(null)
  const [syncInitialTarget, setSyncInitialTarget] = useState<ManualSyncTarget | null>(null)
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncPendingConfigId, setSyncPendingConfigId] = useState<string | null>(null)
  const [policyDirty, setPolicyDirty] = useState(false)
  const [policyReset, setPolicyReset] = useState(0)
  const [policySyncRevision, setPolicySyncRevision] = useState(0)
  const [syncReceipts, setSyncReceipts] = useState<Record<string, SavedSyncReceipt>>({})
  const [localVariables, setLocalVariables] = useState<ConfigurationVariablesResponse | null>(null)
  const [hasPendingAssetAttempt, setHasPendingAssetAttempt] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const variablesRequestedRef = useRef<string | null>(null)
  const formId = useId()
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const alive = useRef(true)
  const lastAssetAttempt = useRef<{ name: string; contentBase64: string; sessionId?: string } | null>(null)
  const autoUpdatedRef = useRef<string | null>(null)
  const selected = entries.find(entry => entry.id === selectedId)
  const editorCategory = configurationView?.category ?? localCategory
  const requestedId = configurationView?.kind === 'configuration' ? configurationView.id : null
  const requestedKind = configurationView?.kind
  const requestedCategory = configurationView?.category
  const collection = !assets && (configurationView ? configurationView.kind === 'category' : selectedId === null)
  const editorVersionChanged = Boolean(selected && !isAsset(selected) && draftVersion !== null && selected.version !== draftVersion)
  const identity = api.identityKey
  const ownerSessions = sessions.filter(session => session.ownerId === api.currentUser?.id)
  const hasArchiveDraft = Boolean(archive && (archive.name.length || archive.content.length))
  const syncPending = Boolean(syncPendingConfigId)
  const hasUnsavedWork = dirty || policyDirty || createDirty || hasArchiveDraft || hasPendingAssetAttempt || (assets && busy) || syncPending

  useEffect(() => { if (active) setHasActivated(true) }, [active])
  useEffect(() => { onDirtyChange?.(hasUnsavedWork) }, [hasUnsavedWork, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => { onBusyChange?.(busy || createBusy); return () => onBusyChange?.(false) }, [busy, createBusy, onBusyChange])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { if (!active) setDrawer(false) }, [active])
  useEffect(() => {
    if (assets || !category && !requestedKind) return
    const nextCategory = requestedCategory ?? category ?? 'skill'
    setLocalCategory(nextCategory)
    setSelectedId(requestedId)
    setDraft(emptyConfiguration(nextCategory))
    setDraftVersion(null)
    setDirty(false)
    setDrawer(false)
    setPolicyReset(value => value + 1)
    setDetailTab('content')
    setCreateCategory(null)
  }, [assets, category, reset, requestedId, requestedKind, requestedCategory])
  useEffect(() => { if (!assets) onConfigurationsChange?.(entries as Configuration[]) }, [assets, entries, onConfigurationsChange])

  useEffect(() => {
    if (!hasActivated || api.hasLegacyCredential) return
    const controller = new AbortController()
    setLoading(true); setError(null)
    void (assets
      ? api.assets(controller.signal).then(result => { if (!controller.signal.aborted) { setEntries(result.assets); setLimits(result.limits) } })
      : api.configurations(controller.signal).then(result => { if (!controller.signal.aborted) { setEntries(result.configurations); setLimits(result.limits) } }))
      .catch(caught => { if (!controller.signal.aborted) setError(errorMessage(caught)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [api, assets, hasActivated, revision])

  useEffect(() => {
    if (!assets && !dirty && !detailLoading && !busy && selected && !isAsset(selected) && draftVersion !== null && selected.version !== draftVersion) {
      const marker = `${selected.id}:${selected.version}`
      if (autoUpdatedRef.current !== marker) {
        autoUpdatedRef.current = marker
        setDetailRevision(value => value + 1)
      }
    }
  }, [assets, dirty, detailLoading, busy, selected, draftVersion])

  useEffect(() => {
    if (!selectedId) {
      setPreview(null)
      setDetailLoading(false)
      setDraft(emptyConfiguration(editorCategory))
      setDraftVersion(null)
      setDirty(false)
      return
    }
    const controller = new AbortController()
    let objectUrl: string | undefined
    setPreview(null); setDetailLoading(true); setError(null)
    if (assets) {
      const entry = entriesRef.current.find(value => value.id === selectedId)
      if (entry && isAsset(entry) && entry.previewable) {
        void api.assetContent(selectedId, true, controller.signal).then(blob => {
          if (controller.signal.aborted) return
          if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(blob.type)) throw new Error('服务未返回支持的图片格式，请下载查看。')
          objectUrl = URL.createObjectURL(blob); setPreview(objectUrl)
        }).catch(caught => { if (!controller.signal.aborted) setError(errorMessage(caught)) }).finally(() => { if (!controller.signal.aborted) setDetailLoading(false) })
      } else {
        setDetailLoading(false)
      }
    } else {
      void api.configuration(selectedId, controller.signal).then(detail => {
        if (controller.signal.aborted) return
        setDraft({
          name: detail.name,
          kind: detail.kind,
          category: configurationCategory(detail),
          ...(detail.integrationKey ? { integrationKey: detail.integrationKey } : {}),
          filename: detail.filename,
          content: detail.content,
        })
        setDirty(false)
        setDraftVersion(detail.version)
        setEntries(current => current.map(entry => entry.id === detail.id ? detail : entry))
        const expectedAutoMarker = `${detail.id}:${detail.version}`
        if (autoUpdatedRef.current === expectedAutoMarker) {
          autoUpdatedRef.current = null
          toast.info('已更新为最新版本。')
        }
      }).catch(caught => {
        if (!controller.signal.aborted) {
          autoUpdatedRef.current = null
          setError(errorMessage(caught))
        }
      }).finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    }
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [api, assets, selectedId, detailRevision, toast])

  function choose(id: string | null, nextCategory = editorCategory) {
    if (busy || createBusy) return
    if (!assets && onConfigurationNavigate) {
      onConfigurationNavigate(id ? { kind: 'configuration', category: nextCategory, id } : { kind: 'category', category: nextCategory })
      if (!hasUnsavedWork) setDrawer(false)
      return
    }
    if (!assets && id === selectedId && nextCategory === editorCategory) { setDrawer(false); return }
    if (dirty || policyDirty) { setPendingSelection(id); setPendingCategory(nextCategory); return }
    setLocalCategory(nextCategory); setSelectedId(id); if (!id) setDraft(emptyConfiguration(nextCategory)); setDrawer(false); setDetailTab('content')
  }
  function beginCreate() {
    if (busy || createBusy || loading || !limits) return
    setCreateCategory(editorCategory); setDrawer(false)
  }
  function updateDraft(next: Partial<ConfigurationInput>) { setDraft(current => ({ ...current, ...next })); setDirty(true) }
  function closeArchive() {
    if (busy) return
    if (discardArchive) { setDiscardArchive(false); return }
    if (hasArchiveDraft) setDiscardArchive(true)
    else { setArchive(null); setArchiveError(null) }
  }
  async function action(work: () => Promise<void>, setTargetError: (message: string | null) => void = setError) {
    if (busy) return
    setBusy(true); setTargetError(null)
    try { await work() } catch (caught) { if (alive.current && api.identityKey === identity) setTargetError(errorMessage(caught)) }
    finally { if (alive.current && api.identityKey === identity) setBusy(false) }
  }
  function upsert(entry: Entry) { if (!alive.current || api.identityKey !== identity) return; setEntries(current => [entry, ...current.filter(value => value.id !== entry.id)]); setSelectedId(entry.id) }
  function acceptCreated(entry: Configuration) {
    setCreateCategory(null)
    const preserveDraft = dirty || policyDirty
    if (preserveDraft || syncPending) {
      setEntries(current => [entry, ...current.filter(value => value.id !== entry.id)])
      toast.success(preserveDraft ? syncPending ? '已保存新配置，当前修改与同步任务已保留。' : '已保存新配置，当前修改已保留。' : '已保存新配置，当前同步任务继续保留。')
      return
    }
    upsert(entry); setDraftVersion(entry.version); setDetailTab('content'); toast.success('已保存到账户云端库。'); onConfigurationSaved?.(entry)
  }
  async function createAsset(input: { name: string; contentBase64: string; sessionId?: string }) {
    if (!alive.current || api.identityKey !== identity) throw new ApiError('账户已变化，此次上传已取消。', 0, 'AUTH_CONTEXT_CHANGED')
    const previous = lastAssetAttempt.current
    if (!previous || previous.name !== input.name || previous.contentBase64 !== input.contentBase64 || previous.sessionId !== input.sessionId) {
      lastAssetAttempt.current = input
      setHasPendingAssetAttempt(true)
    }
    const result = await api.createAsset(lastAssetAttempt.current!)
    lastAssetAttempt.current = null
    setHasPendingAssetAttempt(false)
    return result
  }
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''
    if (!file) return
    await action(async () => {
      if (!limits) throw new Error('请先加载资源限制。')
      if (file.size > limits.maxAssetBytes) throw new Error(`单个文件不能超过 ${sizeLabel(limits.maxAssetBytes)}。`)
      const result = await createAsset({ name: file.name, contentBase64: await encodeFile(file) })
      upsert(result)
      if (alive.current) toast.success('已上传到个人资产。')
    })
  }
  async function save() {
    await action(async () => {
      validateConfiguration(draft, limits?.maxConfigurationBytes)
      if (!selectedId || !selected || isAsset(selected) || draftVersion === null) throw new Error('配置上下文已失效，请重新载入后再保存。')
      const saved = await api.updateConfiguration(selectedId, { ...draft, expectedVersion: draftVersion })
      if (!alive.current || api.identityKey !== identity) return
      upsert(saved); setDraftVersion(saved.version); setDirty(false); toast.success('已保存到账户云端库。'); onConfigurationSaved?.(saved)
    })
  }
  const syncTargetId = syncConfiguration?.id ?? null
  const handleSyncPendingChange = useCallback((pending: boolean) => {
    setSyncPendingConfigId(current => pending ? syncTargetId : current === syncTargetId ? null : current)
  }, [syncTargetId])
  const handlePolicySynced = useCallback(() => {
    setPolicySyncRevision(value => value + 1)
  }, [])
  const resourceFilter = assets ? filter : configurationFilter ?? filter
  const categoryMatches = !assets && configurationCategoryLabels[editorCategory].toLowerCase().includes(resourceFilter.trim().toLowerCase())
  const visibleEntries = entries.filter(entry => (isAsset(entry) || configurationCategory(entry) === editorCategory) && (categoryMatches || `${entry.name} ${!isAsset(entry) ? entry.filename : ''}`.toLowerCase().includes(resourceFilter.trim().toLowerCase())))
  const supportsPolicy = Boolean(selected && !isAsset(selected) && ['skill', 'mcp'].includes(configurationCategory(selected)))
  const isCurrentSyncPending = Boolean(selected && syncPendingConfigId === selected.id)
  const showDirtyVersionBanner = Boolean(dirty && editorVersionChanged)
  const isReloadConfirm = pendingSelection === selectedId

  const effectiveVariables = configurationVariables ?? localVariables
  useEffect(() => {
    setLocalVariables(null)
    variablesRequestedRef.current = null
  }, [identity])
  const ensureVariables = useCallback(() => {
    if (assets || api.hasLegacyCredential || effectiveVariables || variablesRequestedRef.current === identity) return
    variablesRequestedRef.current = identity
    void api.configurationVariables().then(result => {
      if (!alive.current || api.identityKey !== identity) return
      setLocalVariables(result)
      onConfigurationVariablesChange?.(result)
    }).catch(() => {
      if (variablesRequestedRef.current === identity) variablesRequestedRef.current = null
    })
  }, [api, assets, effectiveVariables, identity, onConfigurationVariablesChange])

  const configurationEditor = <section className="configuration-detail" aria-label="配置详情">
    <div className="configuration-detail-bar">
      <div className="configuration-detail-meta">
        <span>{detailLoading ? '正在读取配置…' : dirty ? '有未保存的修改' : draftVersion ? `版本 ${draftVersion}` : '读取失败'}</span>
        {selected && !isAsset(selected) && selected.integrationKey ? <span className="configuration-builtin-badge">平台内置</span> : null}
      </div>
      <div className="resource-detail-actions">
        {selected && !isAsset(selected) ? <>
          {!supportsPolicy ? (
            <Button variant="quiet" size="sm" title={dirty ? '请先保存当前修改后再同步设备' : editorVersionChanged ? '请先载入云端新版本' : undefined} disabled={busy || dirty || detailLoading || editorVersionChanged} onClick={() => { setSyncInitialTarget(null); setSyncConfiguration(selected); setSyncOpen(true) }}>
              <SendToBack size={15} />{isCurrentSyncPending ? '查看同步任务' : '同步设备'}
            </Button>
          ) : null}
          <Button variant="quiet" size="sm" disabled={busy || dirty || detailLoading || editorVersionChanged} onClick={() => void action(async () => download(await api.exportConfiguration(selected.id), selected.filename))}>
            <Download size={15} />导出
          </Button>
          <Button variant="quiet" className="icon-button" aria-label="删除配置" disabled={busy} onClick={() => { setDeleteError(null); setDeleteEntry(selected) }}>
            <Trash2 size={16} />
          </Button>
        </> : null}
      </div>
    </div>
    {supportsPolicy ? (
      <div className="configuration-detail-tabs" role="tablist" aria-label="配置详情">
        {(['content', 'sync'] as const).map((tab, index) => (
          <button type="button" role="tab" key={tab} id={`${formId}-${tab}-tab`} aria-controls={`${formId}-${tab}-panel`} aria-selected={detailTab === tab} tabIndex={detailTab === tab ? 0 : -1} onClick={() => setDetailTab(tab)} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const next = event.key === 'Home' ? 'content' : event.key === 'End' ? 'sync' : index === 0 ? 'sync' : 'content'; setDetailTab(next); document.getElementById(`${formId}-${next}-tab`)?.focus() } }}>
            {tab === 'content' ? '内容' : '同步设备'}
            {tab === 'sync' && (policyDirty || isCurrentSyncPending) ? <span className="configuration-unsaved-dot" aria-label={policyDirty ? '同步设置未保存' : '有进行中的同步任务'} /> : null}
          </button>
        ))}
      </div>
    ) : null}
    <div role={supportsPolicy ? 'tabpanel' : undefined} id={`${formId}-content-panel`} aria-labelledby={supportsPolicy ? `${formId}-content-tab` : undefined} hidden={detailTab !== 'content'}>
      <form className="configuration-editor" aria-label="编辑配置" onSubmit={event => { event.preventDefault(); void save() }}>
        <fieldset disabled={busy || detailLoading || loading}>
          <ConfigurationFields draft={draft} category={editorCategory} disabled={busy || detailLoading || loading} resourceKey={selectedId ?? 'unselected'} variables={effectiveVariables} onEnsureVariables={ensureVariables} onOpenVariables={onOpenVariables} onSave={() => { if (!busy && !detailLoading && !loading && dirty && draft.name.trim()) void save() }} onChange={updateDraft} />
        </fieldset>
        <footer className="configuration-footer">
          <Button type="submit" size="sm" variant="primary" disabled={busy || detailLoading || loading || !draft.name.trim() || !selected || !dirty}>
            <Save size={15} />{busy ? '保存中…' : '保存配置'}
          </Button>
          <span>{detailLoading ? '正在读取配置…' : dirty ? '修改尚未保存' : draftVersion ? '已保存到个人配置库' : '未读取到配置内容'}</span>
        </footer>
      </form>
    </div>
    {selected && !isAsset(selected) && supportsPolicy ? (
      <div role="tabpanel" id={`${formId}-sync-panel`} aria-labelledby={`${formId}-sync-tab`} hidden={detailTab !== 'sync'}>
        <ConfigurationSyncPolicyPanel
          key={`${identity}:${selected.id}:${policyReset}`}
          api={api}
          configuration={selected}
          machines={machines}
          active={active}
          contentDirty={dirty || editorVersionChanged || detailLoading}
          onDirtyChange={setPolicyDirty}
          refreshRevision={policySyncRevision}
          manualSyncPending={isCurrentSyncPending}
          manualSyncDisabled={busy || dirty || detailLoading || editorVersionChanged}
          manualSyncTitle={dirty ? '请先保存当前修改后再同步设备' : editorVersionChanged ? '请先载入云端新版本' : undefined}
          onOpenManualSync={target => {
            setSyncInitialTarget(target ?? null)
            setSyncConfiguration(selected)
            setSyncOpen(true)
          }}
        />
      </div>
    ) : null}
  </section>

  const standaloneConfigSelection: ConfigurationView = selectedId
    ? { kind: 'configuration', category: editorCategory, id: selectedId }
    : { kind: 'category', category: editorCategory }

  const collapsedAssets = (
    <>
      <button
        type="button"
        className="rail-collapsed-icon"
        aria-label="展开并搜索资产"
        onClick={expandAndFocusSearch}
      >
        <Search size={16} aria-hidden="true" />
      </button>
      {entries.length > 0 ? <div className="rail-collapsed-divider" aria-hidden="true" /> : null}
      {entries.map(entry => (
        <button
          key={entry.id}
          type="button"
          className={`rail-collapsed-icon${entry.id === selectedId ? ' resource-selected' : ''}`}
          aria-label={entry.name}
          aria-current={entry.id === selectedId ? 'page' : undefined}
          disabled={busy}
          onClick={() => choose(entry.id)}
        >
          {entryIcon(entry)}
        </button>
      ))}
    </>
  )

  const context = (mobile = false) => (
    <SectionRail
      ariaLabel={`${title}资源`}
      mobile={mobile}
      collapsed={mobile ? false : effectiveRailCollapsed}
      onToggleCollapse={mobile ? undefined : toggleRailCollapse}
      collapseLabel={{ expand: `展开${title}导航`, collapse: `收起${title}导航` }}
      className="library-context"
      header={assets ? (
        <RailSearch
          ariaLabel="搜索资产"
          placeholder="搜索资产…"
          value={filter}
          onChange={setFilter}
          inputRef={mobile ? undefined : searchInputRef}
        />
      ) : undefined}
      collapsedContent={assets ? collapsedAssets : (
        collapsedNavigation ?? (
          <ConfigurationCollapsedRail
            selection={standaloneConfigSelection}
            onSelect={value => { if (value.kind === 'category' || value.kind === 'configuration') choose(value.kind === 'configuration' ? value.id : null, value.category) }}
            onExpandSearch={expandAndFocusSearch}
            disabled={busy || createBusy}
            includeVariables={false}
            includeSubscriptions={false}
          />
        )
      )}
      onClick={!assets ? (event => { if (!hasUnsavedWork && !busy && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false) }) : undefined}
      onKeyDown={!assets ? (event => { if (!hasUnsavedWork && !busy && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false) }) : undefined}
    >
      {assets ? (
        <>
          <NavTree label="资产列表" disabled={busy}>
            {visibleEntries.map(entry => (
              <NavTreeItem
                key={entry.id}
                nodeKey={entry.id}
                label={entry.name}
                icon={entryIcon(entry)}
                selected={entry.id === selectedId}
                disabled={busy}
                onSelect={() => choose(entry.id)}
              />
            ))}
          </NavTree>
          {!visibleEntries.length ? <p className="rail-hint">{loading ? '正在加载…' : filter ? '没有匹配项' : '还没有资产'}</p> : null}
        </>
      ) : (
        navigation ?? (
          <ConfigurationTree
            entries={entries as Configuration[]}
            selection={standaloneConfigSelection}
            filter={filter}
            onFilterChange={setFilter}
            expanded={expanded}
            onExpandedChange={(value, open) => setExpanded(current => { const next = new Set(current); if (open) next.add(value); else next.delete(value); return next })}
            onSelect={value => { if (value.kind === 'category' || value.kind === 'configuration') choose(value.kind === 'configuration' ? value.id : null, value.category) }}
            disabled={busy || createBusy}
            includeVariables={false}
            includeSubscriptions={false}
            searchInputRef={mobile ? undefined : searchInputRef}
          />
        )
      )}
    </SectionRail>
  )

  if (api.hasLegacyCredential) return <main className={`module-main library-workspace-main${assets ? '' : ' configuration-workspace-main'}`} aria-label={title}><div className="module-empty"><FolderOpen size={30} /><h2>{title}属于你的账户</h2><p>请在账户页面使用邮箱登录后访问个人云端库。</p></div></main>

  return <>
    {context()}
    <main className={`module-main library-workspace-main${assets ? '' : ' configuration-workspace-main'}`} aria-label={title}>
      <header className="module-toolbar">
        <Button variant="quiet" className="icon-button module-context-toggle" aria-label={`打开${title}资源`} onClick={() => setDrawer(true)}><Menu size={18} /></Button>
        <h1>{assets ? title : collection ? configurationCategoryLabels[editorCategory] : selected?.name ?? '配置详情'}</h1>
        <div className="module-toolbar-actions">
          <Button variant="quiet" className="icon-button" aria-label={`刷新${title}`} disabled={busy || loading || dirty} onClick={() => setRevision(value => value + 1)}><RefreshCw size={16} /></Button>
          {assets ? <>
            <Button size="sm" variant="quiet" onClick={() => { setArchiveError(null); setArchive({ name: '', content: '', sessionId: '' }) }} disabled={busy || !limits}><Archive size={15} />保存文本产物</Button>
            <Button size="sm" onClick={() => fileInput.current?.click()} disabled={busy || !limits}><Upload size={15} />上传</Button>
          </> : (
            <Button size="sm" variant="primary" onClick={beginCreate} disabled={busy || createBusy || loading || !limits}><Plus size={14} />新增{configurationCategoryLabels[editorCategory]}</Button>
          )}
        </div>
      </header>
      {error ? (
        <div className="library-feedback">
          <Notice tone="error">
            {error}
            <button type="button" onClick={() => { if (dirty) setPendingSelection(selectedId); else { setRevision(value => value + 1); setDetailRevision(value => value + 1) } }}>重新加载</button>
            {assets && hasPendingAssetAttempt ? <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void action(async () => {
                  const input = lastAssetAttempt.current
                  if (!input) return
                  const result = await createAsset(input)
                  upsert(result)
                  toast.success('已上传到个人资产。')
                })}
              >
                重试上次上传
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  lastAssetAttempt.current = null
                  setHasPendingAssetAttempt(false)
                  setError(null)
                }}
              >
                清除待重试记录
              </button>
            </> : null}
          </Notice>
        </div>
      ) : null}
      {showDirtyVersionBanner ? (
        <div className="library-feedback">
          <Notice>
            云端已有新版本，当前编辑器保留先前内容。
            <button type="button" onClick={() => setPendingSelection(selectedId)}>载入新版本</button>
          </Notice>
        </div>
      ) : null}
      {assets ? selected && isAsset(selected) ? (
        <div className="module-body asset-detail">
          <header className="resource-detail-heading">
            <div><h2>{selected.name}</h2><p>{sizeLabel(selected.size)} · {selected.mediaType}</p></div>
            <div className="resource-detail-actions">
              <Button variant="quiet" size="sm" disabled={busy} onClick={() => void action(async () => download(await api.assetContent(selected.id), selected.name))}><Download size={15} />下载</Button>
              <Button variant="quiet" size="sm" disabled={busy} onClick={() => { setRenameError(null); setRename(selected.name) }}>重命名</Button>
              <Button variant="quiet" className="icon-button" aria-label="删除资产" disabled={busy} onClick={() => { setDeleteError(null); setDeleteEntry(selected) }}><Trash2 size={16} /></Button>
            </div>
          </header>
          {selected.sessionId ? <p className="resource-provenance">来源会话：{sessions.find(session => session.id === selected.sessionId)?.title ?? '已归档会话'}</p> : null}
          {detailLoading ? <p className="rail-hint" role="status">正在加载预览…</p> : preview ? (
            <div className="asset-image-preview"><ImageViewer src={preview} alt={selected.name} /></div>
          ) : <div className="asset-file-preview"><File size={42} strokeWidth={1.2} /><p>此文件请下载查看。</p></div>}
        </div>
      ) : (
        <div className="module-empty">
          <FolderOpen size={30} strokeWidth={1.4} />
          <h2>把产物留在这里</h2>
          <p>上传图片和文件，或手动保存会话中的文本产物。它们只对当前账户可见。</p>
          <Button disabled={busy || !limits} onClick={() => fileInput.current?.click()}><Upload size={16} />上传文件</Button>
        </div>
      ) : collection ? (
        <section className="configuration-collection" aria-label={`${configurationCategoryConfigLabel(editorCategory)}列表`}>
          {loading ? (
            <div className="configuration-list-empty">
              <p className="rail-hint">正在读取配置…</p>
            </div>
          ) : visibleEntries.length ? (
            <>
              <div className="configuration-collection-heading">
                <h2>已配置{configurationCategoryLabels[editorCategory]}</h2>
              </div>
              <div className="configuration-collection-list">
                <div className="configuration-list-columns" aria-hidden="true"><span>名称</span><span>文件</span><span>格式</span><span>更新时间</span></div>
                {visibleEntries.map(entry => !isAsset(entry) ? (
                  <Button key={entry.id} variant="quiet" className="configuration-list-entry" disabled={busy} onClick={() => choose(entry.id, configurationCategory(entry))}>
                    <span className="configuration-list-name">
                      <ConfigurationIcon category={configurationCategory(entry)} size={16} />
                      <strong>{entry.name}</strong>
                      {entry.integrationKey ? <span className="configuration-builtin-badge">平台内置</span> : null}
                    </span>
                    <span className="configuration-list-filename">{entry.filename}</span>
                    <small className="configuration-list-format">{formatLabel(entry)}</small>
                    <small className="configuration-list-updated">{time(entry.updatedAt)}</small>
                  </Button>
                ) : null)}
              </div>
            </>
          ) : (
            <div className="configuration-list-empty">
              <span className="configuration-list-empty-icon">
                <ConfigurationIcon category={editorCategory} size={18} />
              </span>
              <p>{resourceFilter ? '没有匹配的配置' : `还没有${configurationCategoryConfigLabel(editorCategory)}`}</p>
              {!resourceFilter ? (
                <Button variant="default" size="sm" disabled={busy || !limits} onClick={beginCreate}>
                  <Plus size={14} />创建第一份配置
                </Button>
              ) : (
                <p className="rail-hint">试试其他名称或文件名。</p>
              )}
            </div>
          )}
        </section>
      ) : configurationEditor}
      <input ref={fileInput} type="file" className="sr-only" aria-label="上传资产文件" tabIndex={-1} disabled={busy} onChange={event => void upload(event)} />
    </main>
    {createCategory && limits ? <ConfigurationCreateDialog api={api} category={createCategory} active={active} maxBytes={limits.maxConfigurationBytes} variables={effectiveVariables} onEnsureVariables={ensureVariables} onOpenVariables={onOpenVariables} close={() => setCreateCategory(null)} onDirtyChange={setCreateDirty} onBusyChange={setCreateBusy} onSaved={acceptCreated} /> : null}
    {syncConfiguration ? (
      <ResourceSync
        key={syncConfiguration.id}
        api={api}
        configuration={syncConfiguration}
        machines={machines}
        open={syncOpen && active}
        close={() => setSyncOpen(false)}
        onPendingChange={handleSyncPendingChange}
        receipt={syncReceipts[`${api.origin}:${api.currentUser?.id}:${syncConfiguration.id}`]}
        onReceiptChange={receipt => setSyncReceipts(current => {
          const key = `${api.origin}:${api.currentUser?.id}:${syncConfiguration.id}`
          if (receipt) return current[key]?.operationId === receipt.operationId ? current : { ...current, [key]: receipt }
          if (!(key in current)) return current
          const next = { ...current }
          delete next[key]
          return next
        })}
        onSynced={handlePolicySynced}
        initialSelection={syncInitialTarget}
      />
    ) : null}
    {drawer && active ? <Modal title={`${title}资源`} className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>{context(true)}</Modal> : null}
    <DiscardConfirmDialog
      open={pendingSelection !== undefined}
      title="放弃未保存的修改？"
      description={isReloadConfirm ? '重新载入将丢弃当前未保存的修改，并读取云端最新版本。' : '切换资源将丢弃当前未保存的修改。'}
      cancelLabel="继续编辑"
      confirmLabel={isReloadConfirm ? '放弃并重新载入' : '放弃并切换'}
      onCancel={() => { setPendingSelection(undefined); setPendingCategory(null) }}
      onConfirm={() => {
        setDirty(false)
        setPolicyDirty(false)
        setPolicyReset(value => value + 1)
        if (pendingCategory) setLocalCategory(pendingCategory)
        setSelectedId(pendingSelection ?? null)
        setDetailRevision(value => value + 1)
        setRevision(value => value + 1)
        setPendingSelection(undefined)
        setPendingCategory(null)
        setDrawer(false)
        if (pendingSelection === null) setDraft(emptyConfiguration(pendingCategory ?? editorCategory))
      }}
    />
    <ConfirmDialog
      open={Boolean(deleteEntry)}
      title={`删除${assets ? '资产' : '配置'}？`}
      description={deleteEntry ? (isAsset(deleteEntry) ? `将从个人云端库永久删除「${deleteEntry.name}」，删除后无法恢复。` : `将从个人云端库删除「${deleteEntry.name}」。已同步到设备的副本不会被修改。`) : undefined}
      confirmLabel="删除"
      variant="danger"
      busy={busy}
      error={deleteError}
      onCancel={() => { if (!busy) { setDeleteEntry(null); setDeleteError(null) } }}
      onConfirm={() => {
        if (!deleteEntry) return
        const target = deleteEntry
        void action(async () => {
          if (isAsset(target)) await api.deleteAsset(target.id, target.version)
          else await api.deleteConfiguration(target.id, target.version)
          if (!alive.current || api.identityKey !== identity) return
          setEntries(current => current.filter(entry => entry.id !== target.id))
          setSelectedId(null)
          setDirty(false)
          setDeleteEntry(null)
          setDeleteError(null)
          toast.success('已删除。')
          if (!assets) onConfigurationNavigate?.({ kind: 'category', category: editorCategory }, true)
        }, setDeleteError)
      }}
    />
    {rename !== null && selected && isAsset(selected) ? (
      <Modal title="重命名资产" close={() => { if (!busy) { setRename(null); setRenameError(null) } }} preventClose={busy}>
        <form
          className="dialog-body"
          onSubmit={event => {
            event.preventDefault()
            void action(async () => {
              const result = await api.renameAsset(selected.id, rename.trim(), selected.version)
              upsert(result)
              if (alive.current) {
                setRename(null)
                setRenameError(null)
                toast.success('已重命名资产。')
              }
            }, setRenameError)
          }}
        >
          {renameError ? <Notice tone="error">{renameError}</Notice> : null}
          <FormField label="资产名称" required htmlFor={`${formId}-rename`}>
            <input id={`${formId}-rename`} autoFocus value={rename} onChange={event => { setRename(event.target.value); setRenameError(null) }} disabled={busy} />
          </FormField>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={busy} onClick={() => { setRename(null); setRenameError(null) }}>取消</Button>
            <Button type="submit" variant="primary" disabled={busy || !rename.trim() || rename.trim() === selected.name}>{busy ? '保存中…' : '保存'}</Button>
          </div>
        </form>
      </Modal>
    ) : null}
    {archive ? (
      <Modal title="保存文本产物" wide close={closeArchive} preventClose={busy}>
        <form
          className="dialog-body archive-editor"
          onSubmit={event => {
            event.preventDefault()
            void action(async () => {
              const blob = new Blob([archive.content], { type: 'text/plain' })
              if (!limits || blob.size > limits.maxAssetBytes) throw new Error('文本产物超过单文件大小限制。')
              const saved = await createAsset({ name: archive.name.trim(), contentBase64: await encodeFile(blob), ...(archive.sessionId ? { sessionId: archive.sessionId } : {}) })
              upsert(saved)
              if (alive.current) {
                setArchive(null)
                setArchiveError(null)
                toast.success('文本产物已归档。')
              }
            }, setArchiveError)
          }}
        >
          {archiveError ? <Notice tone="error">{archiveError}</Notice> : null}
          <FormField label="产物名称" required htmlFor={`${formId}-archive-name`}>
            <input id={`${formId}-archive-name`} autoFocus placeholder="例如：调研结论.md" value={archive.name} onChange={event => { setArchive({ ...archive, name: event.target.value }); setArchiveError(null) }} disabled={busy} />
          </FormField>
          <FormField label="来源会话">
            <SelectControl label="来源会话" value={archive.sessionId} options={[{ value: '', label: '不关联会话' }, ...ownerSessions.map(session => ({ value: session.id, label: session.title }))]} onChange={value => { setArchive({ ...archive, sessionId: value }); setArchiveError(null) }} disabled={busy} />
          </FormField>
          {archive.sessionId ? (
            <Button
              variant="quiet"
              size="sm"
              disabled={busy || !(events[archive.sessionId]?.some(event => event.type === 'assistant_message' || event.type === 'assistant_delta'))}
              onClick={() => {
                const loaded = events[archive.sessionId] ?? []
                const lastUser = lastUserIndex(loaded)
                setArchive({ ...archive, content: loaded.slice(lastUser + 1).filter(event => event.type === 'assistant_message' || event.type === 'assistant_delta').map(event => event.text ?? '').join('') })
                setArchiveError(null)
              }}
            >
              填入已加载的最近回复
            </Button>
          ) : null}
          {archive.sessionId && !events[archive.sessionId]?.some(event => event.type === 'assistant_message' || event.type === 'assistant_delta') ? (
            <p className="rail-hint">请先在工作区打开此会话并载入历史，或直接粘贴文本。</p>
          ) : null}
          <FormField label="产物内容" required htmlFor={`${formId}-archive-content`}>
            <textarea id={`${formId}-archive-content`} placeholder="粘贴要保存的文本内容" value={archive.content} onChange={event => { setArchive({ ...archive, content: event.target.value }); setArchiveError(null) }} disabled={busy} />
          </FormField>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={busy} onClick={closeArchive}>取消</Button>
            <Button type="submit" variant="primary" disabled={busy || !archive.name.trim() || !archive.content.trim()}>{busy ? '保存中…' : '保存到资产'}</Button>
          </div>
        </form>
      </Modal>
    ) : null}
    <DiscardConfirmDialog
      open={Boolean(archive && discardArchive && active)}
      title="放弃未保存的产物？"
      description="关闭后将清除当前产物草稿。"
      cancelLabel="继续编辑"
      confirmLabel="放弃草稿"
      onCancel={() => setDiscardArchive(false)}
      onConfirm={() => {
        setArchive(null)
        setDiscardArchive(false)
        setArchiveError(null)
        lastAssetAttempt.current = null
        setHasPendingAssetAttempt(false)
      }}
    />
  </>
}
