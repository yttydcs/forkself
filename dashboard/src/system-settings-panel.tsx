import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  CloudDownload,
  Menu,
  Package,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { FormField } from './form-controls'
import { SectionRail } from './section-rail'
import { formatBytes } from './storage-helpers'
import { EnsureToastProvider, useToast } from './toast'
import type {
  AttachmentQuotaSettings,
  NodeReleaseSummary,
  NodeUpdateChannel,
  NodeUpdateRolloutMode,
  NodeUpdateSettings,
  NodeUpdateSettingsInput,
  SystemSettings,
} from './types'
import { ConfirmDialog, Modal, Notice, Tooltip, time } from './ui'
import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  UIButton,
} from '@/components/ui'
import { errorMessage } from './use-platform'
import './system-settings-panel.css'

type Props = {
  api: PlatformApi
  active: boolean
  navigation: ReactNode
  railCollapsed?: boolean
  onToggleRailCollapse?: () => void
  collapsedNavigation?: ReactNode
  onSettingsChanged?: (settings: SystemSettings) => void
  onDirtyChange: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

const MIB = 1024 * 1024
const MAX_SINGLE_ASSET_MIB = 64
const MAX_ACCOUNT_QUOTA_MIB = 1048576
const MAX_ACCOUNT_ASSETS_LIMIT = 500000

type QuotaDraftInputs = {
  maxAssetMiB: string
  maxAccountMiB: string
  maxAssets: string
}

const DEFAULT_QUOTA_INPUTS: QuotaDraftInputs = {
  maxAssetMiB: '16',
  maxAccountMiB: '10240',
  maxAssets: '50000',
}

function toQuotaInputs(quota?: AttachmentQuotaSettings): QuotaDraftInputs {
  if (!quota) return DEFAULT_QUOTA_INPUTS
  return {
    maxAssetMiB: String(Math.max(1, Math.round(quota.maxAssetBytes / MIB))),
    maxAccountMiB: quota.maxAccountBytes === 0 ? '0' : String(Math.max(1, Math.round(quota.maxAccountBytes / MIB))),
    maxAssets: String(quota.maxAssets),
  }
}

function sameQuotaInputs(left: QuotaDraftInputs, right: QuotaDraftInputs): boolean {
  return (
    left.maxAssetMiB.trim() === right.maxAssetMiB.trim() &&
    left.maxAccountMiB.trim() === right.maxAccountMiB.trim() &&
    left.maxAssets.trim() === right.maxAssets.trim()
  )
}

function formatQuotaSummary(inputs: QuotaDraftInputs): string {
  const single = /^\d+$/.test(inputs.maxAssetMiB.trim()) ? `${Number(inputs.maxAssetMiB.trim())} MiB` : '—'
  const capNum = /^\d+$/.test(inputs.maxAccountMiB.trim()) ? Number(inputs.maxAccountMiB.trim()) : -1
  const capText = capNum === 0
    ? '不限容量'
    : capNum >= 1024 && capNum % 1024 === 0
      ? `${capNum / 1024} GiB`
      : capNum > 0
        ? `${capNum.toLocaleString()} MiB`
        : '—'
  const countNum = /^\d+$/.test(inputs.maxAssets.trim()) ? Number(inputs.maxAssets.trim()) : -1
  const countText = countNum === 0 ? '不限数量' : countNum > 0 ? `${countNum.toLocaleString()} 个` : '—'
  return `单文件 ${single} · 每账号 ${capText} · ${countText}`
}

const DEFAULT_NODE_UPDATE: NodeUpdateSettingsInput = {
  channel: 'dev',
  targetVersion: '',
  releaseSourceUrl: '',
  rolloutMode: 'manual',
  requireIdle: true,
  defaultWorkerImage: '',
  autoCheck: false,
  checkIntervalMinutes: 30,
  autoSetTarget: false,
}

function toEditableNodeUpdate(source: NodeUpdateSettings | NodeUpdateSettingsInput): NodeUpdateSettingsInput {
  return {
    channel: source.channel,
    targetVersion: source.targetVersion,
    releaseSourceUrl: source.releaseSourceUrl,
    rolloutMode: source.rolloutMode,
    requireIdle: source.requireIdle,
    defaultWorkerImage: source.defaultWorkerImage,
    autoCheck: source.autoCheck,
    checkIntervalMinutes: source.checkIntervalMinutes,
    autoSetTarget: source.autoSetTarget,
  }
}

const CHANNEL_OPTIONS: { value: NodeUpdateChannel; label: string }[] = [
  { value: 'stable', label: '稳定版' },
  { value: 'dev', label: '开发版' },
  { value: 'pinned', label: '锁定版本' },
]

const ROLLOUT_MODE_OPTIONS: { value: NodeUpdateRolloutMode; label: string }[] = [
  { value: 'manual', label: '手动升级' },
  { value: 'auto_when_idle', label: '空闲时自动升级' },
]

const STANDARD_PLATFORMS = ['linux/amd64', 'linux/arm64', 'windows/amd64'] as const

const PLATFORM_OPTIONS: { value: string; label: string }[] = [
  { value: 'linux/amd64', label: 'linux/amd64' },
  { value: 'linux/arm64', label: 'linux/arm64' },
  { value: 'windows/amd64', label: 'windows/amd64' },
]

const SAFE_VERSION_RE = /^[A-Za-z0-9._-]+$/

function sameNodeUpdate(left: NodeUpdateSettingsInput, right: NodeUpdateSettingsInput): boolean {
  return (
    left.channel === right.channel &&
    left.targetVersion === right.targetVersion &&
    left.releaseSourceUrl === right.releaseSourceUrl &&
    left.rolloutMode === right.rolloutMode &&
    left.requireIdle === right.requireIdle &&
    left.defaultWorkerImage === right.defaultWorkerImage &&
    left.autoCheck === right.autoCheck &&
    left.checkIntervalMinutes === right.checkIntervalMinutes &&
    left.autoSetTarget === right.autoSetTarget
  )
}

function shortSha(sha256: string): string {
  const trimmed = sha256.trim()
  return trimmed.length > 12 ? `${trimmed.slice(0, 12)}…` : trimmed
}

function orderedPlatforms(artifacts: Record<string, { filename: string; size: number; sha256: string }>): string[] {
  const keys = Object.keys(artifacts)
  const standard = STANDARD_PLATFORMS.filter(key => keys.includes(key))
  const extra = keys.filter(key => !(STANDARD_PLATFORMS as readonly string[]).includes(key)).sort()
  return [...standard, ...extra]
}

export function SystemSettingsPanel(props: Props) {
  return (
    <EnsureToastProvider>
      <SystemSettingsContent {...props} />
    </EnsureToastProvider>
  )
}

function SystemSettingsContent({
  api,
  active,
  navigation,
  railCollapsed,
  onToggleRailCollapse,
  collapsedNavigation,
  onSettingsChanged,
  onDirtyChange,
  onBusyChange,
}: Props) {
  const toast = useToast()
  const formId = useId()
  const identity = api.identityKey
  const alive = useRef(true)
  const onSettingsChangedRef = useRef(onSettingsChanged)
  onSettingsChangedRef.current = onSettingsChanged

  const [settings, setSettings] = useState<SystemSettings | null>(null)
  const [draft, setDraft] = useState<NodeUpdateSettingsInput>(DEFAULT_NODE_UPDATE)
  const [quotaInputs, setQuotaInputs] = useState<QuotaDraftInputs>(DEFAULT_QUOTA_INPUTS)
  const [intervalInput, setIntervalInput] = useState('30')
  const [releases, setReleases] = useState<NodeReleaseSummary[]>([])
  const [releasesTargetVersion, setReleasesTargetVersion] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [drawer, setDrawer] = useState(false)

  // Sync from upstream modal
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncVersion, setSyncVersion] = useState('')
  const [syncChannel, setSyncChannel] = useState<NodeUpdateChannel>('dev')
  const [syncSourceUrl, setSyncSourceUrl] = useState('')
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)

  // Upload binary modal
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadVersion, setUploadVersion] = useState('')
  const [uploadPlatform, setUploadPlatform] = useState<string>('linux/amd64')
  const [uploadSha256, setUploadSha256] = useState('')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploadBusy, setUploadBusy] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ loaded: number; total: number } | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)

  // Delete release dialog
  const [deleteTarget, setDeleteTarget] = useState<NodeReleaseSummary | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => { if (!active) setDrawer(false) }, [active])
  useEffect(() => {
    setSettings(null)
    setDraft(DEFAULT_NODE_UPDATE)
    setQuotaInputs(DEFAULT_QUOTA_INPUTS)
    setIntervalInput('30')
    setReleases([])
    setReleasesTargetVersion('')
    setError(null)
    setSaveError(null)
    setSyncOpen(false)
    setUploadOpen(false)
    setDeleteTarget(null)
    setDrawer(false)
  }, [identity])

  const baselineQuotaInputs = toQuotaInputs(settings?.attachmentQuota)
  const quotaDirty = Boolean(settings && !sameQuotaInputs(quotaInputs, baselineQuotaInputs))
  const intervalDirty = Boolean(
    settings &&
    draft.autoCheck &&
    intervalInput.trim() !== String(settings.nodeUpdate.checkIntervalMinutes),
  )
  const isDirty = Boolean(settings && (!sameNodeUpdate(draft, settings.nodeUpdate) || intervalDirty || quotaDirty))
  const busy = saving || syncBusy || uploadBusy || deleteBusy

  useEffect(() => { onDirtyChange(isDirty || busy); return () => onDirtyChange(false) }, [isDirty, busy, onDirtyChange])
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError(null)
    try {
      const [settingsRes, releasesRes] = await Promise.all([
        api.systemSettings(signal),
        api.nodeReleases(signal),
      ])
      if (signal?.aborted || !alive.current || api.identityKey !== identity) return
      setSettings(settingsRes.settings)
      const editable = toEditableNodeUpdate(settingsRes.settings.nodeUpdate)
      setDraft(editable)
      setQuotaInputs(toQuotaInputs(settingsRes.settings.attachmentQuota))
      setIntervalInput(String(editable.checkIntervalMinutes))
      setReleases(releasesRes.releases)
      setReleasesTargetVersion(releasesRes.targetVersion)
      setSaveError(null)
      onSettingsChangedRef.current?.(settingsRes.settings)
    } catch (caught) {
      if (!signal?.aborted && alive.current && api.identityKey === identity) {
        setError(errorMessage(caught))
      }
    } finally {
      if (!signal?.aborted && alive.current && api.identityKey === identity) {
        setLoading(false)
      }
    }
  }, [api, identity])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    void loadAll(controller.signal)
    return () => controller.abort()
  }, [active, revision, loadAll])

  const persistedTargetVersion = (settings?.nodeUpdate.targetVersion || releasesTargetVersion).trim()

  async function persistSettings(
    nextNodeUpdate: NodeUpdateSettingsInput,
    successText: string,
    preserveOtherDraftFields = false,
    nextAttachmentQuota?: AttachmentQuotaSettings,
  ) {
    if (!settings || busy) return false
    const trimmedTarget = nextNodeUpdate.targetVersion.trim()
    if (trimmedTarget && !SAFE_VERSION_RE.test(trimmedTarget)) {
      setSaveError('目标版本号仅允许字母、数字、点、下划线或连字符。')
      return false
    }
    if (
      !Number.isInteger(nextNodeUpdate.checkIntervalMinutes) ||
      nextNodeUpdate.checkIntervalMinutes < 5 ||
      nextNodeUpdate.checkIntervalMinutes > 1440
    ) {
      setSaveError('检查间隔须为 5 到 1440 之间的整数（分钟）。')
      return false
    }
    setSaving(true)
    setSaveError(null)
    try {
      const payload: NodeUpdateSettingsInput = {
        ...toEditableNodeUpdate(nextNodeUpdate),
        targetVersion: trimmedTarget,
        releaseSourceUrl: nextNodeUpdate.releaseSourceUrl.trim(),
        defaultWorkerImage: nextNodeUpdate.defaultWorkerImage.trim(),
      }
      const res = await api.saveSystemSettings({
        expectedVersion: settings.version,
        nodeUpdate: payload,
        ...(nextAttachmentQuota ? { attachmentQuota: nextAttachmentQuota } : {}),
      })
      if (!alive.current || api.identityKey !== identity) return false
      setSettings(res.settings)
      const editable = toEditableNodeUpdate(res.settings.nodeUpdate)
      setDraft(current =>
        preserveOtherDraftFields
          ? { ...current, targetVersion: editable.targetVersion }
          : editable,
      )
      if (!preserveOtherDraftFields) {
        setIntervalInput(String(editable.checkIntervalMinutes))
        setQuotaInputs(toQuotaInputs(res.settings.attachmentQuota ?? nextAttachmentQuota))
      }
      setReleasesTargetVersion(res.settings.nodeUpdate.targetVersion)
      onSettingsChangedRef.current?.(res.settings)
      toast.success(successText)
      return true
    } catch (caught) {
      if (alive.current && api.identityKey === identity) {
        setSaveError(errorMessage(caught))
      }
      return false
    } finally {
      if (alive.current && api.identityKey === identity) setSaving(false)
    }
  }

  async function submitSettingsForm() {
    if (!settings) return
    let checkIntervalMinutes = draft.checkIntervalMinutes
    if (draft.autoCheck) {
      const trimmedInterval = intervalInput.trim()
      if (!/^\d+$/.test(trimmedInterval)) {
        setSaveError('检查间隔须为 5 到 1440 之间的整数（分钟）。')
        return
      }
      checkIntervalMinutes = Number(trimmedInterval)
    } else if (!Number.isInteger(checkIntervalMinutes) || checkIntervalMinutes < 5 || checkIntervalMinutes > 1440) {
      checkIntervalMinutes = settings.nodeUpdate.checkIntervalMinutes || 30
    }

    let nextAttachmentQuota: AttachmentQuotaSettings | undefined
    if (settings.attachmentQuota !== undefined || quotaDirty) {
      const rawAsset = quotaInputs.maxAssetMiB.trim()
      const rawAccount = quotaInputs.maxAccountMiB.trim()
      const rawCount = quotaInputs.maxAssets.trim()
      if (!/^\d+$/.test(rawAsset)) {
        setSaveError(`单个附件上限须为 1 到 ${MAX_SINGLE_ASSET_MIB} 之间的整数（MiB）。`)
        return
      }
      const assetMiB = Number(rawAsset)
      if (assetMiB < 1 || assetMiB > MAX_SINGLE_ASSET_MIB) {
        setSaveError(`单个附件上限须为 1 到 ${MAX_SINGLE_ASSET_MIB} 之间的整数（MiB）。`)
        return
      }
      if (!/^\d+$/.test(rawAccount)) {
        setSaveError('每账号附件总容量须为 0（不限）到 1048576 之间的整数（MiB）。')
        return
      }
      const accountMiB = Number(rawAccount)
      if (accountMiB < 0 || accountMiB > MAX_ACCOUNT_QUOTA_MIB) {
        setSaveError('每账号附件总容量须为 0（不限）到 1048576 之间的整数（MiB）。')
        return
      }
      if (accountMiB > 0 && accountMiB < assetMiB) {
        setSaveError('每账号附件总容量不能小于单个附件上限（填 0 表示不限制）。')
        return
      }
      if (!/^\d+$/.test(rawCount)) {
        setSaveError(`每账号附件数量须为 0（不限）到 ${MAX_ACCOUNT_ASSETS_LIMIT} 之间的整数。`)
        return
      }
      const maxAssets = Number(rawCount)
      if (maxAssets < 0 || maxAssets > MAX_ACCOUNT_ASSETS_LIMIT) {
        setSaveError(`每账号附件数量须为 0（不限）到 ${MAX_ACCOUNT_ASSETS_LIMIT} 之间的整数。`)
        return
      }
      nextAttachmentQuota = {
        maxAssetBytes: assetMiB * MIB,
        maxAccountBytes: accountMiB * MIB,
        maxAssets,
      }
    }

    await persistSettings({ ...draft, checkIntervalMinutes }, '系统设置已保存。', false, nextAttachmentQuota)
  }

  async function handleFormSubmit(event: FormEvent) {
    event.preventDefault()
    await submitSettingsForm()
  }

  async function handleSetReleaseTarget(version: string) {
    if (!settings) return
    await persistSettings({ ...toEditableNodeUpdate(settings.nodeUpdate), targetVersion: version }, `已将目标版本设为 ${version}。`, true)
  }

  function openSyncModal() {
    if (busy) return
    setSyncVersion('')
    setSyncChannel(draft.channel)
    setSyncSourceUrl('')
    setSyncError(null)
    setSyncOpen(true)
  }

  async function handleSyncSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedVersion = syncVersion.trim()
    if (trimmedVersion && !SAFE_VERSION_RE.test(trimmedVersion)) {
      setSyncError('版本号仅允许字母、数字、点、下划线或连字符。')
      return
    }
    setSyncBusy(true)
    setSyncError(null)
    try {
      const res = await api.syncNodeRelease({
        ...(trimmedVersion ? { version: trimmedVersion } : {}),
        channel: syncChannel,
        ...(syncSourceUrl.trim() ? { sourceUrl: syncSourceUrl.trim() } : {}),
      })
      if (!alive.current || api.identityKey !== identity) return
      setReleases(current => [res.release, ...current.filter(item => item.version !== res.release.version)])
      setSyncOpen(false)
      toast.success(`已从更新源同步版本 ${res.release.version}。`)
    } catch (caught) {
      if (alive.current && api.identityKey === identity) {
        setSyncError(errorMessage(caught))
      }
    } finally {
      if (alive.current && api.identityKey === identity) setSyncBusy(false)
    }
  }

  function openUploadModal() {
    if (busy) return
    setUploadVersion('')
    setUploadPlatform('linux/amd64')
    setUploadSha256('')
    setUploadFile(null)
    setUploadProgress(null)
    setUploadError(null)
    setUploadOpen(true)
  }

  async function handleUploadSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedVersion = uploadVersion.trim()
    if (!trimmedVersion || !SAFE_VERSION_RE.test(trimmedVersion)) {
      setUploadError('请输入有效的版本号（仅允许字母、数字、点、下划线或连字符）。')
      return
    }
    if (!uploadFile) {
      setUploadError('请选择要上传的安装包文件。')
      return
    }
    const [os, arch] = uploadPlatform.split('/')
    if (!os || !arch) {
      setUploadError('请选择有效的目标平台。')
      return
    }
    const formData = new FormData()
    formData.append('version', trimmedVersion)
    formData.append('os', os)
    formData.append('arch', arch)
    if (uploadSha256.trim()) formData.append('sha256', uploadSha256.trim())
    formData.append('file', uploadFile)

    setUploadBusy(true)
    setUploadError(null)
    setUploadProgress({ loaded: 0, total: uploadFile.size })
    try {
      const res = await api.uploadNodeRelease(formData, {
        onProgress: (loaded, total) => {
          if (alive.current) setUploadProgress({ loaded, total: total || uploadFile.size })
        },
      })
      if (!alive.current || api.identityKey !== identity) return
      setReleases(current => [res.release, ...current.filter(item => item.version !== res.release.version)])
      setUploadOpen(false)
      setUploadProgress(null)
      toast.success(`已上传 ${res.release.version}（${uploadPlatform}）。`)
    } catch (caught) {
      if (alive.current && api.identityKey === identity) {
        setUploadError(errorMessage(caught))
      }
    } finally {
      if (alive.current && api.identityKey === identity) setUploadBusy(false)
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || busy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await api.deleteNodeRelease(deleteTarget.version)
      if (!alive.current || api.identityKey !== identity) return
      setReleases(current => current.filter(item => item.version !== deleteTarget.version))
      toast.success(`已删除安装包 ${deleteTarget.version}。`)
      setDeleteTarget(null)
    } catch (caught) {
      if (alive.current && api.identityKey === identity) {
        setDeleteError(errorMessage(caught))
      }
    } finally {
      if (alive.current && api.identityKey === identity) setDeleteBusy(false)
    }
  }

  const sidebar = (mobile = false) => (
    <SectionRail
      ariaLabel="配置分类"
      mobile={mobile}
      collapsed={mobile ? false : railCollapsed}
      onToggleCollapse={mobile ? undefined : onToggleRailCollapse}
      collapseLabel={{ expand: '展开配置导航', collapse: '收起配置导航' }}
      className="library-context"
      collapsedContent={collapsedNavigation}
      onClick={event => { if (!isDirty && !busy && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false) }}
      onKeyDown={event => { if (!isDirty && !busy && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false) }}
    >
      {navigation}
    </SectionRail>
  )

  const uploadPercent = uploadProgress && uploadProgress.total > 0
    ? Math.min(100, Math.round((uploadProgress.loaded / uploadProgress.total) * 100))
    : 0

  return (
    <>
      {sidebar()}
      <main className="module-main configuration-workspace-main system-settings-canvas" aria-label="系统设置">
        <header className="system-settings-header">
          <div className="system-settings-header-left">
            <UIButton
              variant="ghost"
              size="icon-sm"
              className="module-context-toggle"
              aria-label="打开配置分类"
              onClick={() => setDrawer(true)}
            >
              <Menu size={16} aria-hidden="true" />
            </UIButton>
            <h1>系统设置</h1>
            {settings ? (
              <Badge
                variant="secondary"
                className="font-mono"
                title={settings.updatedAt ? `最近更新：${time(settings.updatedAt)}` : undefined}
              >
                配置版本 v{settings.version}
              </Badge>
            ) : null}
            {isDirty ? <Badge variant="warning">有未保存修改</Badge> : null}
          </div>

          <div className="system-settings-header-actions">
            <Tooltip content="刷新">
              <UIButton
                variant="ghost"
                size="icon-sm"
                aria-label="刷新系统设置"
                disabled={busy || loading}
                onClick={() => setRevision(value => value + 1)}
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
              </UIButton>
            </Tooltip>
            {isDirty ? (
              <UIButton
                variant="ghost"
                size="sm"
                disabled={busy || !settings}
                onClick={() => {
                  if (settings) {
                    const editable = toEditableNodeUpdate(settings.nodeUpdate)
                    setDraft(editable)
                    setQuotaInputs(toQuotaInputs(settings.attachmentQuota))
                    setIntervalInput(String(editable.checkIntervalMinutes))
                  }
                  setSaveError(null)
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />重置修改
              </UIButton>
            ) : null}
            <UIButton
              variant="default"
              size="sm"
              disabled={busy || !settings || !isDirty}
              onClick={() => void submitSettingsForm()}
            >
              <Save size={13} aria-hidden="true" />{saving ? '保存中…' : '保存设置'}
            </UIButton>
          </div>
        </header>

        <div className="system-settings-scroll">
        <div className="system-settings-page">
          {error ? (
            <Notice tone="error">
              {error}
              <UIButton size="sm" variant="ghost" onClick={() => setRevision(value => value + 1)}>重新加载</UIButton>
            </Notice>
          ) : null}

          {saveError ? (
            <Notice tone="error">
              {saveError}
              <UIButton size="sm" variant="ghost" onClick={() => setRevision(value => value + 1)}>拉取最新配置</UIButton>
            </Notice>
          ) : null}

          {settings?.nodeUpdate.lastCheckError ? (
            <div className="system-settings-check-warning" role="status">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>上次自动检查异常：{settings.nodeUpdate.lastCheckError}</span>
            </div>
          ) : null}

          {loading && !settings ? (
            <div className="system-settings-group" role="status" aria-label="正在加载系统设置">
              <div className="p-4 flex flex-col gap-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            </div>
          ) : (
            <form className="system-settings-form-stack" aria-label="节点更新策略表单" noValidate onSubmit={event => void handleFormSubmit(event)}>
              <section className="system-settings-section" aria-label="更新策略">
                <div className="system-settings-section-head">
                  <h2>更新策略</h2>
                  {settings && (settings.nodeUpdate.lastCheckedAt || settings.nodeUpdate.latestAvailableVersion) ? (
                    <div className="system-settings-inline-meta">
                      {settings.nodeUpdate.lastCheckedAt ? <span>上次检查：{time(settings.nodeUpdate.lastCheckedAt)}</span> : null}
                      {settings.nodeUpdate.latestAvailableVersion ? (
                        <span>
                          上游最新：<code className="font-mono">{settings.nodeUpdate.latestAvailableVersion}</code>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="system-settings-group">
                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-channel`}>版本通道</label>
                      <span>从更新源同步时默认跟踪的发布通道。</span>
                    </div>
                    <div className="system-settings-row-control is-compact">
                      <Select
                        value={draft.channel}
                        disabled={busy || !settings}
                        onValueChange={val => setDraft(current => ({ ...current, channel: val as NodeUpdateChannel }))}
                      >
                        <SelectTrigger id={`${formId}-channel`} aria-label="版本通道" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CHANNEL_OPTIONS.map(opt => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-rollout`}>升级方式</label>
                      <span>手动按需在设备页触发，或等待设备空闲时自动升级。</span>
                    </div>
                    <div className="system-settings-row-control is-compact">
                      <Select
                        value={draft.rolloutMode}
                        disabled={busy || !settings}
                        onValueChange={val => setDraft(current => ({ ...current, rolloutMode: val as NodeUpdateRolloutMode }))}
                      >
                        <SelectTrigger id={`${formId}-rollout`} aria-label="升级方式" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ROLLOUT_MODE_OPTIONS.map(opt => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-target-version`}>目标版本</label>
                      <span>在线设备统一升级到的目标版本，留空则不强制。</span>
                    </div>
                    <div className="system-settings-row-control is-target">
                      <Input
                        id={`${formId}-target-version`}
                        className="font-mono text-xs"
                        type="text"
                        placeholder="留空不强制，例如 v1.4.0"
                        value={draft.targetVersion}
                        disabled={busy || !settings}
                        onChange={event => setDraft(current => ({ ...current, targetVersion: event.target.value }))}
                      />
                      {releases.length > 0 ? (
                        <DropdownMenu>
                          <Tooltip content="从已缓存安装包选择">
                            <DropdownMenuTrigger asChild>
                              <UIButton
                                variant="outline"
                                size="icon-sm"
                                className="h-9 w-9 shrink-0"
                                aria-label="从已缓存安装包选择"
                                disabled={busy || !settings}
                              >
                                <ChevronDown size={14} />
                              </UIButton>
                            </DropdownMenuTrigger>
                          </Tooltip>
                          <DropdownMenuContent align="end">
                            {releases.map(rel => (
                              <DropdownMenuItem
                                key={rel.version}
                                onSelect={() => setDraft(current => ({ ...current, targetVersion: rel.version }))}
                              >
                                <span className="font-mono text-xs">{rel.version}</span>
                                {rel.version === draft.targetVersion ? <Check size={13} className="ml-auto" /> : null}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  </div>

                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-require-idle`}>等待任务结束后再升级</label>
                      <span>{draft.requireIdle
                        ? '等设备空闲后再更新。'
                        : '可恢复的会话会短暂中断，重启后尝试继续一次。等待审批或无法恢复时会推迟更新。'}</span>
                    </div>
                    <Switch
                      id={`${formId}-require-idle`}
                      aria-label="等待任务结束后再升级"
                      checked={draft.requireIdle}
                      disabled={busy || !settings}
                      onCheckedChange={checked => setDraft(current => ({ ...current, requireIdle: checked }))}
                    />
                  </div>

                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-auto-check`}>定时检查新版本</label>
                      <span>按设定间隔自动检查更新源，发现新版本后提前下载到本地缓存。</span>
                    </div>
                    <Switch
                      id={`${formId}-auto-check`}
                      aria-label="定时检查新版本"
                      checked={draft.autoCheck}
                      disabled={busy || !settings}
                      onCheckedChange={enabled => {
                        setDraft(current => ({ ...current, autoCheck: enabled }))
                        if (enabled && (!intervalInput.trim() || !/^\d+$/.test(intervalInput.trim()))) {
                          setIntervalInput(String(draft.checkIntervalMinutes || 30))
                        }
                      }}
                    />
                  </div>

                  {draft.autoCheck ? (
                    <>
                      <div className="system-settings-row is-sub">
                        <div className="system-settings-row-copy">
                          <label htmlFor={`${formId}-check-interval`}>检查间隔（分钟）</label>
                          <span>支持 5～1440 分钟，默认 30 分钟。</span>
                        </div>
                        <div className="system-settings-interval-control">
                          <Input
                            id={`${formId}-check-interval`}
                            className="w-24 font-mono text-xs text-right tabular-nums"
                            type="number"
                            min={5}
                            max={1440}
                            step={1}
                            value={intervalInput}
                            disabled={busy || !settings}
                            onChange={event => {
                              const raw = event.target.value
                              setIntervalInput(raw)
                              const parsed = Number(raw)
                              if (raw.trim() !== '' && Number.isInteger(parsed)) {
                                setDraft(current => ({ ...current, checkIntervalMinutes: parsed }))
                              }
                            }}
                          />
                          <span className="text-xs text-muted-foreground">分钟</span>
                        </div>
                      </div>

                      <div className="system-settings-row is-sub">
                        <div className="system-settings-row-copy">
                          <label htmlFor={`${formId}-auto-target`}>发现新版本后自动设为目标版本</label>
                          <span>搭配「空闲时自动升级」可实现新版本自动同步并推送给在线设备。</span>
                        </div>
                        <Switch
                          id={`${formId}-auto-target`}
                          aria-label="发现新版本后自动设为目标版本"
                          checked={draft.autoSetTarget}
                          disabled={busy || !settings}
                          onCheckedChange={checked => setDraft(current => ({ ...current, autoSetTarget: checked }))}
                        />
                      </div>
                    </>
                  ) : null}
                </div>
              </section>

              <section className="system-settings-section" aria-label="更新源与镜像">
                <div className="system-settings-section-head">
                  <h2>更新源与镜像</h2>
                </div>

                <div className="system-settings-group">
                  <div className="system-settings-row is-stacked">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-release-source`}>更新源地址</label>
                      <span>支持 GitHub Releases API 或自定义镜像源，用于拉取各平台安装包和校验文件。</span>
                    </div>
                    <Input
                      id={`${formId}-release-source`}
                      className="font-mono text-xs"
                      type="text"
                      placeholder="https://api.github.com/repos/yttydcs/forkself/releases"
                      value={draft.releaseSourceUrl}
                      disabled={busy || !settings}
                      onChange={event => setDraft(current => ({ ...current, releaseSourceUrl: event.target.value }))}
                    />
                  </div>

                  <div className="system-settings-row is-stacked">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-worker-image`}>默认节点镜像</label>
                      <span>新建弹性节点或常用节点时默认使用的容器镜像，留空则沿用内置默认镜像。</span>
                    </div>
                    <Input
                      id={`${formId}-worker-image`}
                      className="font-mono text-xs"
                      type="text"
                      placeholder="例如 ghcr.io/yttydcs/forkself/worker:latest"
                      value={draft.defaultWorkerImage}
                      disabled={busy || !settings}
                      onChange={event => setDraft(current => ({ ...current, defaultWorkerImage: event.target.value }))}
                    />
                  </div>
                </div>
              </section>

              <section className="system-settings-section" aria-label="附件与存储配额">
                <div className="system-settings-section-head">
                  <h2>附件与存储配额</h2>
                  {settings ? (
                    <div className="system-settings-inline-meta">
                      <span>{formatQuotaSummary(quotaInputs)}</span>
                    </div>
                  ) : null}
                </div>

                <div className="system-settings-group">
                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-max-asset-mib`}>单个附件上限</label>
                      <span>会话上传、粘贴图片或分身自动交付单个文件的最大体积（支持 1～64 MiB）。</span>
                    </div>
                    <div className="system-settings-interval-control">
                      <Input
                        id={`${formId}-max-asset-mib`}
                        className="w-28 font-mono text-xs text-right tabular-nums"
                        type="number"
                        min={1}
                        max={MAX_SINGLE_ASSET_MIB}
                        step={1}
                        value={quotaInputs.maxAssetMiB}
                        disabled={busy || !settings}
                        onChange={event => setQuotaInputs(current => ({ ...current, maxAssetMiB: event.target.value }))}
                      />
                      <span className="text-xs text-muted-foreground">MiB</span>
                    </div>
                  </div>

                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-max-account-mib`}>每账号附件总容量</label>
                      <span>填 0 表示不限制；包含该账号在个人与各项目会话中的全部附件（默认 10240 MiB 即 10 GiB）。</span>
                    </div>
                    <div className="system-settings-interval-control">
                      <Input
                        id={`${formId}-max-account-mib`}
                        className="w-28 font-mono text-xs text-right tabular-nums"
                        type="number"
                        min={0}
                        max={MAX_ACCOUNT_QUOTA_MIB}
                        step={1}
                        value={quotaInputs.maxAccountMiB}
                        disabled={busy || !settings}
                        onChange={event => setQuotaInputs(current => ({ ...current, maxAccountMiB: event.target.value }))}
                      />
                      <span className="text-xs text-muted-foreground">MiB</span>
                    </div>
                  </div>

                  <div className="system-settings-row">
                    <div className="system-settings-row-copy">
                      <label htmlFor={`${formId}-max-assets`}>每账号附件数量</label>
                      <span>填 0 表示不限制；单账号累计可保存的附件个数上限（默认 50,000 个）。</span>
                    </div>
                    <div className="system-settings-interval-control">
                      <Input
                        id={`${formId}-max-assets`}
                        className="w-28 font-mono text-xs text-right tabular-nums"
                        type="number"
                        min={0}
                        max={MAX_ACCOUNT_ASSETS_LIMIT}
                        step={1}
                        value={quotaInputs.maxAssets}
                        disabled={busy || !settings}
                        onChange={event => setQuotaInputs(current => ({ ...current, maxAssets: event.target.value }))}
                      />
                      <span className="text-xs text-muted-foreground">个</span>
                    </div>
                  </div>
                </div>
              </section>
            </form>
          )}

          <section className="system-settings-section" aria-label="安装包管理">
            <div className="system-settings-section-head">
              <h2>安装包管理</h2>
              <div className="system-settings-head-actions">
                <UIButton size="sm" variant="outline" disabled={busy} onClick={openSyncModal}>
                  <CloudDownload size={13} aria-hidden="true" />从更新源同步
                </UIButton>
                <UIButton size="sm" variant="outline" disabled={busy} onClick={openUploadModal}>
                  <Upload size={13} aria-hidden="true" />上传安装包
                </UIButton>
              </div>
            </div>

            {loading && releases.length === 0 && !settings ? (
              <div className="system-settings-group p-4" role="status" aria-label="正在加载安装包">
                <Skeleton className="h-16 w-full" />
              </div>
            ) : releases.length > 0 ? (
              <div className="system-settings-group">
                {releases.map(release => {
                  const isTarget = Boolean(persistedTargetVersion && release.version === persistedTargetVersion)
                  const platforms = orderedPlatforms(release.artifacts)
                  return (
                    <article
                      key={release.version}
                      className={`system-release-row${isTarget ? ' is-target' : ''}`}
                    >
                      <div className="system-release-head">
                        <div className="system-release-identity">
                          <div className="system-release-title-row">
                            <span className="system-release-version font-mono">{release.version}</span>
                            {isTarget ? (
                              <Badge variant="success">
                                <Check size={11} aria-hidden="true" />当前目标版本
                              </Badge>
                            ) : null}
                            {release.channel ? <Badge variant="secondary">{release.channel}</Badge> : null}
                            {release.commit ? <Badge variant="secondary" className="font-mono">{release.commit.slice(0, 7)}</Badge> : null}
                          </div>
                          <div className="system-release-sub">
                            {release.builtAt ? <span>构建：{time(release.builtAt)}</span> : null}
                            {release.source ? <span>来源：{release.source}</span> : null}
                            <span>{platforms.length} 个平台</span>
                          </div>
                        </div>
                        <div className="system-release-actions">
                          <UIButton
                            size="sm"
                            variant={isTarget ? 'ghost' : 'outline'}
                            disabled={busy || !settings || isTarget}
                            onClick={() => void handleSetReleaseTarget(release.version)}
                          >
                            {isTarget ? '已是目标版本' : '设为目标版本'}
                          </UIButton>
                          <Tooltip content={isTarget ? '当前目标版本不可删除，请先切换目标版本' : `删除安装包 ${release.version}`}>
                            <UIButton
                              size="icon-sm"
                              variant="ghost"
                              className="text-muted-foreground hover:text-destructive"
                              aria-label={`删除发布包 ${release.version}`}
                              disabled={busy || isTarget}
                              onClick={() => {
                                setDeleteError(null)
                                setDeleteTarget(release)
                              }}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </UIButton>
                          </Tooltip>
                        </div>
                      </div>

                      <div className="system-release-artifacts">
                        {platforms.length > 0 ? platforms.map(platform => {
                          const artifact = release.artifacts[platform]
                          return (
                            <Tooltip key={platform} content={`${artifact.filename} · SHA-256: ${artifact.sha256}`}>
                              <span className="system-artifact-pill">
                                <span className="system-artifact-platform font-mono">{platform}</span>
                                <span className="system-artifact-meta">{formatBytes(artifact.size)}</span>
                                <code className="system-artifact-sha font-mono">{shortSha(artifact.sha256)}</code>
                              </span>
                            </Tooltip>
                          )
                        }) : (
                          <span className="muted-note">暂无平台安装包</span>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : (
              <div className="system-releases-empty">
                <Package size={20} strokeWidth={1.6} aria-hidden="true" />
                <p>还没有缓存任何安装包，可以从更新源同步，或手动上传离线包。</p>
                <div className="system-settings-head-actions">
                  <UIButton size="sm" variant="outline" disabled={busy} onClick={openSyncModal}>
                    <CloudDownload size={13} aria-hidden="true" />从更新源同步
                  </UIButton>
                  <UIButton size="sm" variant="outline" disabled={busy} onClick={openUploadModal}>
                    <Upload size={13} aria-hidden="true" />上传安装包
                  </UIButton>
                </div>
              </div>
            )}
          </section>
        </div>
        </div>

        {drawer && active ? (
          <Modal title="配置分类" className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>
            {sidebar(true)}
          </Modal>
        ) : null}

        {syncOpen ? (
          <Modal
            title="从更新源同步"
            className="system-settings-modal"
            preventClose={syncBusy}
            close={() => { if (!syncBusy) setSyncOpen(false) }}
          >
            <form className="system-settings-modal-form" onSubmit={event => void handleSyncSubmit(event)}>
              {syncError ? <Notice tone="error">{syncError}</Notice> : null}
              <FormField label="版本号（选填）" htmlFor={`${formId}-sync-version`} hint="留空则按所选通道拉取最新版本。">
                <Input
                  id={`${formId}-sync-version`}
                  className="font-mono"
                  type="text"
                  placeholder="留空拉取最新，例如 dev-21-2b4851b"
                  value={syncVersion}
                  disabled={syncBusy}
                  onChange={event => setSyncVersion(event.target.value)}
                />
              </FormField>
              <FormField label="同步通道" htmlFor={`${formId}-sync-channel`}>
                <Select
                  value={syncChannel}
                  disabled={syncBusy}
                  onValueChange={val => setSyncChannel(val as NodeUpdateChannel)}
                >
                  <SelectTrigger id={`${formId}-sync-channel`} aria-label="同步通道" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CHANNEL_OPTIONS.map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="自定义更新源地址（选填）" htmlFor={`${formId}-sync-source`} hint="留空则使用当前设置中保存的更新源地址。">
                <Input
                  id={`${formId}-sync-source`}
                  className="font-mono"
                  type="text"
                  placeholder={draft.releaseSourceUrl || 'https://api.github.com/repos/yttydcs/forkself/releases'}
                  value={syncSourceUrl}
                  disabled={syncBusy}
                  onChange={event => setSyncSourceUrl(event.target.value)}
                />
              </FormField>
              <div className="dialog-actions">
                <UIButton variant="ghost" disabled={syncBusy} onClick={() => setSyncOpen(false)}>取消</UIButton>
                <UIButton type="submit" variant="default" disabled={syncBusy}>
                  <CloudDownload size={14} aria-hidden="true" />{syncBusy ? '同步中…' : '开始同步'}
                </UIButton>
              </div>
            </form>
          </Modal>
        ) : null}

        {uploadOpen ? (
          <Modal
            title="上传安装包"
            className="system-settings-modal"
            preventClose={uploadBusy}
            close={() => { if (!uploadBusy) setUploadOpen(false) }}
          >
            <form className="system-settings-modal-form" onSubmit={event => void handleUploadSubmit(event)}>
              {uploadError ? <Notice tone="error">{uploadError}</Notice> : null}
              <FormField label="版本号" required htmlFor={`${formId}-upload-version`} hint="仅允许字母、数字、点、下划线或连字符，例如 v1.4.0。">
                <Input
                  id={`${formId}-upload-version`}
                  className="font-mono"
                  type="text"
                  placeholder="例如 dev-22-abc1234"
                  value={uploadVersion}
                  disabled={uploadBusy}
                  onChange={event => setUploadVersion(event.target.value)}
                />
              </FormField>
              <FormField label="目标平台" required htmlFor={`${formId}-upload-platform`}>
                <Select value={uploadPlatform} disabled={uploadBusy} onValueChange={setUploadPlatform}>
                  <SelectTrigger id={`${formId}-upload-platform`} aria-label="目标平台" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PLATFORM_OPTIONS.map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="SHA-256 校验值（选填）" htmlFor={`${formId}-upload-sha`} hint="留空时由服务端自动计算校验值。">
                <Input
                  id={`${formId}-upload-sha`}
                  className="font-mono"
                  type="text"
                  placeholder="64 位十六进制 SHA-256，可留空"
                  value={uploadSha256}
                  disabled={uploadBusy}
                  onChange={event => setUploadSha256(event.target.value)}
                />
              </FormField>
              <FormField label="安装包文件" required htmlFor={`${formId}-upload-file`} hint="单文件最大 128 MiB。">
                <div className="system-upload-file-box">
                  <input
                    id={`${formId}-upload-file`}
                    type="file"
                    disabled={uploadBusy}
                    onChange={event => setUploadFile(event.target.files?.[0] ?? null)}
                  />
                  {uploadFile ? (
                    <span className="system-upload-file-meta font-mono">
                      已选择：{uploadFile.name}（{formatBytes(uploadFile.size)}）
                    </span>
                  ) : null}
                </div>
              </FormField>

              {uploadBusy && uploadProgress ? (
                <div className="system-upload-progress" role="status">
                  <div className="system-upload-progress-head">
                    <span>正在上传并校验…</span>
                    <span className="font-mono">{uploadPercent}%</span>
                  </div>
                  <div
                    className="system-upload-progress-track"
                    role="progressbar"
                    aria-valuenow={uploadPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="system-upload-progress-fill" style={{ width: `${uploadPercent}%` }} />
                  </div>
                </div>
              ) : null}

              <div className="dialog-actions">
                <UIButton variant="ghost" disabled={uploadBusy} onClick={() => setUploadOpen(false)}>取消</UIButton>
                <UIButton type="submit" variant="default" disabled={uploadBusy}>
                  <Upload size={14} aria-hidden="true" />{uploadBusy ? '上传中…' : '确认上传'}
                </UIButton>
              </div>
            </form>
          </Modal>
        ) : null}

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title={deleteTarget ? `删除安装包 ${deleteTarget.version}？` : '删除安装包？'}
          description="删除后本地将不再保留该版本的安装包，在线设备将无法下载升级。"
          confirmLabel="确认删除"
          variant="danger"
          busy={deleteBusy}
          error={deleteError}
          onCancel={() => { if (!deleteBusy) { setDeleteTarget(null); setDeleteError(null) } }}
          onConfirm={() => void handleConfirmDelete()}
        />
      </main>
    </>
  )
}
