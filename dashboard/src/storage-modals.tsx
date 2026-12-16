import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Cloud,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  FolderTree,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { storageMirrorUrl, storageWebdavUrl } from './api'
import type { PlatformApi } from './api'
import { normalizeCloudSkillSlug, validCloudSkillSlug } from './cloud-skill-contract'
import type { CloudSkillDetail } from './cloud-skill-contract'
import { canCreateProjectSession } from './composer-helpers'
import { CheckboxControl, FormField, SwitchControl } from './form-controls'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { normalizeStoragePath } from './storage-contract'
import type {
  MirrorPublication,
  StorageDevice,
  StorageDriverDescriptor,
  StorageDriverField,
  StorageImplementation,
  StoragePolicy,
  StorageScope,
  StorageVolume,
} from './storage-contract'
import {
  AGGREGATION_META,
  DIR_MODE_META,
  copyTextToClipboard,
  driverVisualMeta,
  formatBytes,
  sanitizeStorageSlug,
} from './storage-helpers'
import { useToast } from './toast'
import type { Machine, Project } from './types'
import { Button, Modal, Notice, Tooltip } from './ui'
import { errorMessage } from './use-platform'

export function DriverIcon({ driver, size = 18 }: { driver: string; size?: number }) {
  switch (driver) {
    case 'node_storage':
      return <Server size={size} aria-hidden="true" />
    case 'google_drive':
      return <Cloud size={size} aria-hidden="true" />
    case 's3':
      return <Database size={size} aria-hidden="true" />
    case 'webdav':
      return <Globe size={size} aria-hidden="true" />
    case 'local_fs':
      return <HardDrive size={size} aria-hidden="true" />
    default:
      return <HardDrive size={size} aria-hidden="true" />
  }
}

const FALLBACK_DRIVERS: StorageDriverDescriptor[] = [
  {
    id: 'node_storage',
    name: 'Node 节点存储',
    category: 'node',
    description: '挂载自己在线 Node 节点的本地目录，读写高速且受沙箱白名单保护。',
    capabilities: { nativeDir: true, rangeRead: true, streamingWrite: true, directRedirect: false, quotaReport: true },
    fields: [
      { key: 'machineId', label: '选择在线节点', type: 'machine_select', required: true },
      { key: 'subpath', label: '存储子目录', type: 'text', defaultValue: 'volumes/default', placeholder: 'volumes/default', helpText: '位于节点存储目录内的相对路径，自动创建。' },
      { key: 'customAllowedPath', label: '自定义白名单绝对路径', type: 'text', placeholder: '可选，须位于节点白名单目录内', helpText: '仅当需要直连节点已有数据目录时填写；越界路径会被节点直接拒绝。' },
    ],
  },
  {
    id: 'google_drive',
    name: 'Google Drive 网盘',
    category: 'cloud_drive',
    description: '接入个人 Google Drive（支持 Google AI Ultra 30TB 空间），文件隔离在独立目录中。',
    capabilities: { nativeDir: true, rangeRead: true, streamingWrite: true, directRedirect: false, quotaReport: true, oauthProvider: 'google_drive' },
    fields: [
      { key: 'clientId', label: 'OAuth Client ID', type: 'text', placeholder: 'xxxx.apps.googleusercontent.com' },
      { key: 'clientSecret', label: 'OAuth Client Secret', type: 'password', secret: true, placeholder: 'GOCSPX-...' },
      { key: 'refreshToken', label: 'Refresh Token', type: 'password', secret: true, placeholder: '通过上方授权向导自动获取，或手动粘贴' },
      { key: 'rcloneTokenJson', label: 'rclone Token JSON', type: 'password', secret: true, placeholder: '{"access_token":"...","refresh_token":"..."}' },
      { key: 'rootFolderPath', label: '网盘隔离目录', type: 'text', defaultValue: '/AIBuilder-Storage', placeholder: '/AIBuilder-Storage', helpText: '所有平台文件将隔离存放在此目录下，不触碰网盘内其他资料。' },
      { key: 'qpsLimit', label: '请求速率上限 (QPS)', type: 'number', defaultValue: 2, helpText: '限制每秒 API 调用次数，避免触发 Google 限流。' },
    ],
  },
  {
    id: 's3',
    name: 'MinIO / S3 对象存储',
    category: 'object',
    description: '兼容 MinIO、AWS S3、Cloudflare R2、阿里云 OSS、腾讯云 COS 等对象存储。',
    capabilities: { nativeDir: true, rangeRead: true, streamingWrite: true, directRedirect: true, quotaReport: false },
    fields: [
      { key: 'endpoint', label: '服务端点 (Endpoint)', type: 'text', required: true, placeholder: 'http://10.3.3.5:9000 或 https://s3.amazonaws.com' },
      { key: 'bucket', label: '存储桶名称 (Bucket)', type: 'text', required: true, placeholder: 'my-storage-bucket' },
      { key: 'region', label: '区域 (Region)', type: 'text', defaultValue: 'us-east-1', placeholder: 'us-east-1' },
      { key: 'accessKeyId', label: 'Access Key ID', type: 'text', required: true, placeholder: '访问密钥 ID' },
      { key: 'secretAccessKey', label: 'Secret Access Key', type: 'password', secret: true, required: true, placeholder: '访问密钥 Secret' },
      { key: 'rootPrefix', label: '目录前缀', type: 'text', placeholder: '可选，例如 ai-builder/' },
      { key: 'forcePathStyle', label: '使用 Path-Style 路径风格', type: 'boolean', defaultValue: true, helpText: '自建 MinIO 通常需要开启此项。' },
      { key: 'transferMode', label: '下载传输模式', type: 'select', defaultValue: 'proxy', options: [{ value: 'proxy', label: '经平台代理流式传输（兼容性最好）' }, { value: 'redirect', label: '预签名直链重定向（减轻平台带宽）' }] },
    ],
  },
  {
    id: 'webdav',
    name: 'WebDAV / Alist 外部网盘',
    category: 'protocol',
    description: '挂载 Alist、OpenList、群晖 NAS、Nextcloud 等标准 WebDAV 存储。',
    capabilities: { nativeDir: true, rangeRead: true, streamingWrite: true, directRedirect: false, quotaReport: false },
    fields: [
      { key: 'endpointUrl', label: 'WebDAV 地址', type: 'text', required: true, placeholder: 'https://nas.example.com/dav' },
      { key: 'username', label: '用户名', type: 'text', placeholder: '可选' },
      { key: 'password', label: '密码或应用令牌', type: 'password', secret: true, placeholder: '可选' },
      { key: 'rootPath', label: '远程根目录', type: 'text', defaultValue: '/', placeholder: '/' },
    ],
  },
  {
    id: 'local_fs',
    name: '平台本地目录',
    category: 'local',
    description: '使用 Controller 服务器本地磁盘目录（仅网站管理员可用）。',
    adminOnly: true,
    capabilities: { nativeDir: true, rangeRead: true, streamingWrite: true, directRedirect: false, quotaReport: true },
    fields: [
      { key: 'rootPath', label: '服务器目录路径', type: 'text', placeholder: '留空则自动分配平台默认存储子目录' },
    ],
  },
]

const ADVANCED_FIELD_KEYS = new Set([
  'customAllowedPath',
  'qpsLimit',
  'rootPrefix',
  'forcePathStyle',
  'transferMode',
  'region',
])

/* ==========================================================================
   1. StorageDeviceModal (Add / Edit Storage Device)
   ========================================================================== */
export function StorageDeviceModal({
  api,
  scope,
  isSiteAdmin,
  drivers,
  machines,
  currentUserId,
  device,
  initialDriverId,
  onClose,
  onSaved,
}: {
  api: PlatformApi
  scope: StorageScope
  isSiteAdmin: boolean
  drivers: readonly StorageDriverDescriptor[]
  machines: readonly Machine[]
  currentUserId?: string
  device?: StorageDevice
  initialDriverId?: string
  onClose: () => void
  onSaved: (device: StorageDevice) => void
}) {
  const toast = useToast()
  const formId = useId()
  const isEdit = Boolean(device)
  const availableDrivers = useMemo(() => {
    const source = drivers.length ? drivers : FALLBACK_DRIVERS
    return source.filter((item) => !item.adminOnly || (isSiteAdmin && scope === 'global'))
  }, [drivers, isSiteAdmin, scope])

  const defaultDriverId = device?.driver ?? initialDriverId ?? availableDrivers[0]?.id ?? 'node_storage'
  const [driverId, setDriverId] = useState(defaultDriverId)
  const activeDriver = useMemo(
    () => availableDrivers.find((d) => d.id === driverId) ?? drivers.find((d) => d.id === driverId) ?? availableDrivers[0],
    [availableDrivers, drivers, driverId],
  )

  const [name, setName] = useState(device?.name ?? '')
  const [description, setDescription] = useState(device?.description ?? '')
  const [configValues, setConfigValues] = useState<Record<string, unknown>>(() => ({ ...(device?.config ?? {}) }))
  const [secretValues, setSecretValues] = useState<Record<string, string>>({})
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({})
  const [googleAuthMode, setGoogleAuthMode] = useState<'oauth' | 'rclone'>(() =>
    device?.secretSet?.rcloneTokenJson && !device?.secretSet?.refreshToken ? 'rclone' : 'oauth',
  )
  const [googleRedirectUri, setGoogleRedirectUri] = useState(() =>
    typeof window !== 'undefined' && window.location?.origin ? `${window.location.origin}/oauth/google/callback` : 'http://localhost',
  )
  const [googleAuthCode, setGoogleAuthCode] = useState('')
  const [googleAuthorizeLink, setGoogleAuthorizeLink] = useState<string | null>(null)
  const [oauthBusy, setOauthBusy] = useState(false)
  const [oauthSuccess, setOauthSuccess] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // Initialize field defaults when switching drivers in create mode
  useEffect(() => {
    if (isEdit || !activeDriver) return
    setConfigValues((prev) => {
      const next = { ...prev }
      for (const field of activeDriver.fields) {
        if (!field.secret && next[field.key] === undefined && field.defaultValue !== undefined) {
          next[field.key] = field.defaultValue
        }
      }
      return next
    })
  }, [activeDriver, isEdit])

  const eligibleMachines = useMemo(() => {
    return machines.filter((machine) => {
      if (machine.revoked || machine.kind === 'kubernetes_cluster') return false
      if (currentUserId && machine.ownerId && machine.ownerId !== currentUserId) return false
      return true
    })
  }, [machines, currentUserId])

  const machineOptions: ChoiceOption<string>[] = useMemo(() => {
    return eligibleMachines.map((machine) => {
      const freeText = machine.storage ? `剩余 ${formatBytes(machine.storage.freeBytes)}` : (machine.online ? '在线' : '离线')
      const relayText = machine.storageRelay?.connected ? '存储通道已连' : machine.online ? '节点在线' : '节点离线'
      return {
        value: machine.id,
        label: machine.name,
        description: `${relayText} · ${freeText}`,
        icon: <Server size={13} aria-hidden="true" />,
      }
    })
  }, [eligibleMachines])

  const selectedMachineId = typeof configValues.machineId === 'string' ? configValues.machineId : ''
  const selectedMachine = eligibleMachines.find((m) => m.id === selectedMachineId)

  const fields = useMemo(() => {
    if (!activeDriver) return []
    return activeDriver.fields.filter((f) => {
      if (f.adminOnly && !isSiteAdmin) return false
      if (driverId === 'google_drive') {
        if (googleAuthMode === 'rclone' && f.key === 'refreshToken') return false
        if (googleAuthMode === 'oauth' && f.key === 'rcloneTokenJson') return false
      }
      return true
    })
  }, [activeDriver, driverId, googleAuthMode, isSiteAdmin])

  const primaryFields = fields.filter((f) => !ADVANCED_FIELD_KEYS.has(f.key))
  const advancedFields = fields.filter((f) => ADVANCED_FIELD_KEYS.has(f.key))

  async function handleGoogleAuthorize() {
    const clientId = String(configValues.clientId ?? '').trim()
    if (!clientId) {
      setError('请先填写 OAuth Client ID，再前往 Google 登录授权。')
      return
    }
    setOauthBusy(true)
    setError(null)
    try {
      const res = await api.googleDriveAuthorizeUrl({
        clientId,
        redirectUri: googleRedirectUri.trim() || 'http://localhost',
      })
      if (!alive.current) return
      setGoogleAuthorizeLink(res.url)
      window.open(res.url, '_blank', 'noopener,noreferrer')
      toast.info('已打开 Google 授权页，完成授权后将回调地址中的 code 粘贴回下方即可。')
    } catch (caught) {
      if (alive.current) setError(errorMessage(caught))
    } finally {
      if (alive.current) setOauthBusy(false)
    }
  }

  async function handleGoogleExchange() {
    const clientId = String(configValues.clientId ?? '').trim()
    const clientSecret = (secretValues.clientSecret ?? '').trim()
    let rawCode = googleAuthCode.trim()
    if (rawCode.includes('code=')) {
      try {
        const parsed = new URL(rawCode)
        rawCode = parsed.searchParams.get('code')?.trim() || rawCode
      } catch {
        const match = rawCode.match(/[?&]code=([^&]+)/)
        if (match) rawCode = decodeURIComponent(match[1])
      }
    }
    if (!clientId || !clientSecret || !rawCode) {
      setError('换取长期令牌需要填写 Client ID、Client Secret 以及授权回调 code。')
      return
    }
    setOauthBusy(true)
    setError(null)
    try {
      const res = await api.googleDriveExchangeCode({
        clientId,
        clientSecret,
        code: rawCode,
        redirectUri: googleRedirectUri.trim() || 'http://localhost',
      })
      if (!alive.current) return
      setSecretValues((prev) => ({ ...prev, refreshToken: res.refreshToken }))
      setOauthSuccess(true)
      setGoogleAuthCode('')
      toast.success('已成功获取 Google Drive 长期刷新令牌。')
    } catch (caught) {
      if (alive.current) setError(errorMessage(caught))
    } finally {
      if (alive.current) setOauthBusy(false)
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('请为存储设备起一个易于辨识的名称。')
      return
    }
    const nextConfig: Record<string, unknown> = {}
    const nextSecrets: Record<string, string> = {}

    for (const field of fields) {
      if (field.secret) {
        const val = (secretValues[field.key] ?? '').trim()
        const alreadySet = Boolean(device?.secretSet?.[field.key])
        if (field.required && !val && !alreadySet) {
          setError(`请填写「${field.label}」。`)
          return
        }
        if (val) nextSecrets[field.key] = val
      } else if (field.type === 'boolean') {
        nextConfig[field.key] = Boolean(configValues[field.key] ?? field.defaultValue ?? false)
      } else if (field.type === 'number') {
        const raw = configValues[field.key]
        if (raw !== undefined && raw !== '') {
          const parsed = Number(raw)
          if (!Number.isFinite(parsed)) {
            setError(`「${field.label}」必须是有效数字。`)
            return
          }
          nextConfig[field.key] = parsed
        }
      } else {
        const val = String(configValues[field.key] ?? '').trim()
        if (field.required && !val) {
          setError(`请填写「${field.label}」。`)
          return
        }
        if (val) nextConfig[field.key] = val
      }
    }

    if (driverId === 'google_drive' && !isEdit) {
      if (googleAuthMode === 'rclone' && !nextSecrets.rcloneTokenJson) {
        setError('请粘贴 rclone Token JSON，或切换回 OAuth 向导授权。')
        return
      }
      if (googleAuthMode === 'oauth' && !nextSecrets.refreshToken) {
        setError('请先通过 Google 登录向导获取 Refresh Token，或手动粘贴已有的 Refresh Token。')
        return
      }
    }

    setBusy(true)
    setError(null)
    try {
      const saved = isEdit && device
        ? await api.updateStorageDevice(device.id, {
            name: trimmedName,
            description: description.trim() || undefined,
            config: nextConfig,
            ...(Object.keys(nextSecrets).length > 0 ? { secrets: nextSecrets } : {}),
          })
        : await api.createStorageDevice({
            scope,
            name: trimmedName,
            driver: driverId,
            description: description.trim() || undefined,
            config: nextConfig,
            ...(Object.keys(nextSecrets).length > 0 ? { secrets: nextSecrets } : {}),
          })
      if (!alive.current) return
      toast.success(isEdit ? `已更新存储设备「${saved.name}」。` : `已添加存储设备「${saved.name}」。`)
      onSaved(saved)
    } catch (caught) {
      if (alive.current) setError(errorMessage(caught))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  function renderField(field: StorageDriverField) {
    const id = `${formId}-field-${field.key}`
    if (field.type === 'machine_select') {
      return (
        <div key={field.key} className="storage-section">
          <FormField label={field.label} hint={field.helpText} required={field.required}>
            <SelectControl
              label={field.label}
              value={selectedMachineId}
              options={machineOptions}
              placeholder={machineOptions.length ? '选择一台 Node 节点' : '暂无可用 Node 节点'}
              disabled={busy || !machineOptions.length}
              onChange={(val) => {
                setConfigValues((prev) => ({ ...prev, [field.key]: val }))
                if (!name.trim()) {
                  const picked = eligibleMachines.find((m) => m.id === val)
                  if (picked) setName(`${picked.name} 本地存储`)
                }
                setError(null)
              }}
            />
          </FormField>
          {selectedMachine ? (
            <div className="storage-rule-summary-item">
              <div>
                <strong>{selectedMachine.name}</strong>
                <span> · {selectedMachine.storage ? `可用 ${formatBytes(selectedMachine.storage.freeBytes)} / 共 ${formatBytes(selectedMachine.storage.totalBytes)}` : '待上报磁盘空间'}</span>
              </div>
              {selectedMachine.storage?.storageDir ? (
                <code className="mono">{selectedMachine.storage.storageDir}</code>
              ) : null}
            </div>
          ) : !machineOptions.length ? (
            <Notice tone="info">还没有可用的 Node 节点。请先在「设备」页面接入一台个人电脑或服务器节点。</Notice>
          ) : null}
        </div>
      )
    }

    if (field.type === 'boolean') {
      return (
        <SwitchControl
          key={field.key}
          checked={Boolean(configValues[field.key] ?? field.defaultValue ?? false)}
          disabled={busy}
          onChange={(e) => setConfigValues((prev) => ({ ...prev, [field.key]: e.target.checked }))}
        >
          <span>
            {field.label}
            {field.helpText ? <span className="storage-card-subtitle"> · {field.helpText}</span> : null}
          </span>
        </SwitchControl>
      )
    }

    if (field.type === 'select') {
      const options: ChoiceOption<string>[] = (field.options ?? []).map((o) => ({ value: o.value, label: o.label }))
      return (
        <FormField key={field.key} label={field.label} hint={field.helpText} required={field.required}>
          <SelectControl
            label={field.label}
            value={String(configValues[field.key] ?? field.defaultValue ?? options[0]?.value ?? '')}
            options={options}
            disabled={busy}
            onChange={(val) => setConfigValues((prev) => ({ ...prev, [field.key]: val }))}
          />
        </FormField>
      )
    }

    if (field.secret || field.type === 'password') {
      const hasSaved = Boolean(device?.secretSet?.[field.key])
      const revealed = Boolean(revealedSecrets[field.key])
      const isTextarea = field.key === 'rcloneTokenJson'
      return (
        <FormField
          key={field.key}
          label={field.label}
          htmlFor={id}
          hint={field.helpText}
          required={field.required && !hasSaved}
          action={hasSaved ? <span className="storage-pill is-healthy"><ShieldCheck size={11} aria-hidden="true" />已加密保存</span> : undefined}
        >
          {isTextarea ? (
            <textarea
              id={id}
              rows={3}
              disabled={busy}
              placeholder={hasSaved ? '已加密保存，留空保持不变' : (field.placeholder ?? '')}
              value={secretValues[field.key] ?? ''}
              onChange={(e) => { setSecretValues((prev) => ({ ...prev, [field.key]: e.target.value })); setError(null) }}
            />
          ) : (
            <div className="secret-input-field">
              <input
                id={id}
                type={revealed ? 'text' : 'password'}
                autoComplete="new-password"
                disabled={busy}
                placeholder={hasSaved ? '已加密保存，留空保持不变' : (field.placeholder ?? '')}
                value={secretValues[field.key] ?? ''}
                onChange={(e) => { setSecretValues((prev) => ({ ...prev, [field.key]: e.target.value })); setError(null) }}
              />
              <Tooltip content={revealed ? '隐藏密文' : '显示明文'}>
                <button
                  type="button"
                  className="secret-input-toggle"
                  aria-label={revealed ? `隐藏${field.label}` : `显示${field.label}`}
                  aria-pressed={revealed}
                  onClick={() => setRevealedSecrets((prev) => ({ ...prev, [field.key]: !prev[field.key] }))}
                >
                  {revealed ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                </button>
              </Tooltip>
            </div>
          )}
        </FormField>
      )
    }

    return (
      <FormField key={field.key} label={field.label} htmlFor={id} hint={field.helpText} required={field.required}>
        <input
          id={id}
          type={field.type === 'number' ? 'number' : 'text'}
          disabled={busy}
          placeholder={field.placeholder ?? ''}
          value={configValues[field.key] === undefined ? '' : String(configValues[field.key])}
          onChange={(e) => { setConfigValues((prev) => ({ ...prev, [field.key]: e.target.value })); setError(null) }}
        />
      </FormField>
    )
  }

  return (
    <Modal
      title={isEdit ? `编辑存储设备 · ${device?.name}` : (scope === 'global' ? '添加全局存储设备' : '添加私人存储设备')}
      wide
      preventClose={busy || oauthBusy}
      close={() => { if (!busy && !oauthBusy) onClose() }}
    >
      <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleSubmit(e)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        {!isEdit ? (
          <FormField label="选择存储后端类型">
            <div className="storage-choice-grid">
              {availableDrivers.map((item) => {
                const meta = driverVisualMeta(item.id, item.name, item.description)
                const selected = item.id === driverId
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`storage-choice-card${selected ? ' is-selected' : ''}`}
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => {
                      setDriverId(item.id)
                      setConfigValues({})
                      setSecretValues({})
                      setError(null)
                      setOauthSuccess(false)
                      setGoogleAuthorizeLink(null)
                    }}
                  >
                    <span className={`storage-card-icon accent-${meta.accent}`}>
                      <DriverIcon driver={item.id} size={17} />
                    </span>
                    <span className="storage-choice-copy">
                      <strong>{meta.shortName}</strong>
                      <span>{meta.tagline}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </FormField>
        ) : null}

        <div className="storage-field-row">
          <FormField label="设备名称" htmlFor={`${formId}-name`} required>
            <input
              id={`${formId}-name`}
              autoFocus
              disabled={busy}
              placeholder={driverId === 'google_drive' ? '例如：我的 Google 30TB 网盘' : driverId === 's3' ? '例如：内网 MinIO 备份盘' : '给这台存储设备起个易懂的名字'}
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null) }}
            />
          </FormField>
          <FormField label="备注说明" htmlFor={`${formId}-desc`}>
            <input
              id={`${formId}-desc`}
              disabled={busy}
              placeholder="可选，记录位置或用途"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </FormField>
        </div>

        {driverId === 'google_drive' ? (
          <div className="storage-oauth-box">
            <div className="storage-section-head">
              <div className="storage-chip-row">
                <span className="storage-pill is-accent"><ShieldCheck size={12} aria-hidden="true" />独立目录隔离</span>
                <span className="storage-card-subtitle">文件仅存放在网盘的 /AIBuilder-Storage 目录，不会触碰个人资料与相册。</span>
              </div>
              <div className="storage-scope-switch" role="group" aria-label="Google Drive 认证方式">
                <button
                  type="button"
                  aria-pressed={googleAuthMode === 'oauth'}
                  onClick={() => setGoogleAuthMode('oauth')}
                >
                  OAuth 向导授权
                </button>
                <button
                  type="button"
                  aria-pressed={googleAuthMode === 'rclone'}
                  onClick={() => setGoogleAuthMode('rclone')}
                >
                  粘贴 rclone Token JSON
                </button>
              </div>
            </div>

            {googleAuthMode === 'oauth' ? (
              <details className="storage-advanced-disclosure" open={!isEdit}>
                <summary>Google Drive 30TB 长期授权 3 步指南（避免 7 天过期）</summary>
                <div className="storage-advanced-body">
                  <ol className="storage-oauth-guide">
                    <li>在 Google Cloud Console 创建个人项目并启用 <strong>Google Drive API</strong>，创建一个 OAuth 客户端（Web 或桌面应用）。</li>
                    <li>在 <strong>OAuth 同意屏幕 (Audience)</strong> 点击 <strong>「发布应用 / In production」</strong>（个人自用无需提交审核，可彻底避免测试模式下 Refresh Token 7 天失效）。</li>
                    <li>填好下方 <strong>Client ID</strong> 与 <strong>Client Secret</strong> 后，点击下方按钮登录 Google，复制回调 URL（或其中的 <code>code</code> 参数）粘贴回来即可自动换取长期令牌。</li>
                  </ol>
                  <FormField
                    label="OAuth 回调地址 (Redirect URI)"
                    htmlFor={`${formId}-redirect`}
                    hint="需与 Google Cloud Console 中填写的重定向 URI 一致"
                  >
                    <div className="storage-secret-input-wrap">
                      <input
                        id={`${formId}-redirect`}
                        value={googleRedirectUri}
                        onChange={(e) => setGoogleRedirectUri(e.target.value)}
                        disabled={busy || oauthBusy}
                      />
                      <Tooltip content="复制回调地址">
                        <Button
                          variant="quiet"
                          size="sm"
                          className="icon-button"
                          aria-label="复制回调地址"
                          onClick={() => void copyTextToClipboard(googleRedirectUri).then((ok) => ok && toast.success('已复制回调地址。'))}
                        >
                          <Copy size={14} aria-hidden="true" />
                        </Button>
                      </Tooltip>
                    </div>
                  </FormField>
                  <div className="storage-oauth-actions">
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busy || oauthBusy || !String(configValues.clientId ?? '').trim()}
                      onClick={() => void handleGoogleAuthorize()}
                    >
                      <ExternalLink size={14} aria-hidden="true" />前往 Google 登录授权
                    </Button>
                    {googleAuthorizeLink ? (
                      <a href={googleAuthorizeLink} target="_blank" rel="noopener noreferrer" className="button button-sm button-quiet">
                        手动打开授权链接
                      </a>
                    ) : null}
                    {oauthSuccess ? (
                      <span className="storage-pill is-healthy"><Check size={12} aria-hidden="true" />已获取长期 Refresh Token</span>
                    ) : null}
                  </div>
                  <div className="storage-secret-input-wrap">
                    <input
                      aria-label="Google 授权回调 code 或完整回调链接"
                      placeholder="粘贴 Google 授权回调链接或 code= 后的授权码"
                      value={googleAuthCode}
                      disabled={busy || oauthBusy}
                      onChange={(e) => setGoogleAuthCode(e.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy || oauthBusy || !googleAuthCode.trim()}
                      onClick={() => void handleGoogleExchange()}
                    >
                      <KeyRound size={14} aria-hidden="true" />{oauthBusy ? '换取中…' : '换取长期令牌'}
                    </Button>
                  </div>
                </div>
              </details>
            ) : null}
          </div>
        ) : null}

        {primaryFields.map(renderField)}

        {advancedFields.length > 0 ? (
          <details className="storage-advanced-disclosure">
            <summary>高级选项（{advancedFields.length} 项）</summary>
            <div className="storage-advanced-body">
              {advancedFields.map(renderField)}
            </div>
          </details>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {busy ? '保存中…' : isEdit ? '保存设备' : '添加设备'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/* ==========================================================================
   2. StoragePolicyModal (Interactive Visual Storage & Backup Policy Builder)
   ========================================================================== */
type DraftRule = {
  id: string
  name: string
  deviceIds: string[]
  minReplicas: number
  writeMode: 'sync' | 'async'
}

export function StoragePolicyModal({
  api,
  scope,
  devices,
  policy,
  onClose,
  onSaved,
}: {
  api: PlatformApi
  scope: StorageScope
  devices: readonly StorageDevice[]
  policy?: StoragePolicy
  onClose: () => void
  onSaved: (policy: StoragePolicy) => void
}) {
  const toast = useToast()
  const formId = useId()
  const isEdit = Boolean(policy)
  const scopedDevices = useMemo(() => devices.filter((d) => d.scope === scope), [devices, scope])
  const deviceById = useMemo(() => new Map(scopedDevices.map((d) => [d.id, d])), [scopedDevices])

  const [name, setName] = useState(policy?.name ?? '')
  const [description, setDescription] = useState(policy?.description ?? '')
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>(() =>
    policy?.deviceIds?.length
      ? [...policy.deviceIds]
      : scopedDevices[0]
        ? [scopedDevices[0].id]
        : [],
  )
  const [aggregation, setAggregation] = useState<StoragePolicy['aggregation']>(
    policy?.aggregation ?? (scopedDevices.length > 1 ? 'most_free' : 'single'),
  )
  const [minTotalReplicas, setMinTotalReplicas] = useState<number>(policy?.minTotalReplicas ?? 1)
  const [rules, setRules] = useState<DraftRule[]>(() =>
    (policy?.rules ?? []).map((rule) => ({ ...rule, deviceIds: [...rule.deviceIds] })),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ruleSeq = useRef(0)

  const maxReplicas = Math.max(1, selectedDeviceIds.length)
  const effectiveMinTotal = Math.min(Math.max(1, minTotalReplicas), maxReplicas)

  function togglePoolDevice(deviceId: string) {
    setError(null)
    setSelectedDeviceIds((prev) => {
      const next = prev.includes(deviceId) ? prev.filter((id) => id !== deviceId) : [...prev, deviceId]
      if (next.length <= 1 && aggregation !== 'single') setAggregation('single')
      else if (next.length > 1 && aggregation === 'single') setAggregation('most_free')
      setMinTotalReplicas((current) => Math.min(Math.max(1, current), Math.max(1, next.length)))
      setRules((currRules) =>
        currRules.map((rule) => {
          const filtered = rule.deviceIds.filter((id) => next.includes(id))
          return {
            ...rule,
            deviceIds: filtered,
            minReplicas: Math.min(Math.max(1, rule.minReplicas), Math.max(1, filtered.length)),
          }
        }),
      )
      return next
    })
  }

  function movePoolDevice(index: number, delta: -1 | 1) {
    setSelectedDeviceIds((prev) => {
      const target = index + delta
      if (target < 0 || target >= prev.length) return prev
      const copy = [...prev]
      ;[copy[index], copy[target]] = [copy[target], copy[index]]
      return copy
    })
  }

  function addRule() {
    if (!selectedDeviceIds.length) return
    ruleSeq.current += 1
    setRules((prev) => [
      ...prev,
      {
        id: `draft_${ruleSeq.current}`,
        name: prev.length === 0 ? '主盘快速落盘' : `冷备分组 ${prev.length + 1}`,
        deviceIds: [selectedDeviceIds[Math.min(prev.length, selectedDeviceIds.length - 1)]],
        minReplicas: 1,
        writeMode: prev.length === 0 ? 'sync' : 'async',
      },
    ])
  }

  function updateRule(index: number, patch: Partial<DraftRule>) {
    setRules((prev) => prev.map((r, idx) => (idx === index ? { ...r, ...patch } : r)))
    setError(null)
  }

  function toggleRuleDevice(ruleIndex: number, deviceId: string) {
    setRules((prev) =>
      prev.map((rule, idx) => {
        if (idx !== ruleIndex) return rule
        const nextIds = rule.deviceIds.includes(deviceId)
          ? rule.deviceIds.filter((id) => id !== deviceId)
          : [...rule.deviceIds, deviceId]
        return {
          ...rule,
          deviceIds: nextIds,
          minReplicas: Math.min(Math.max(1, rule.minReplicas), Math.max(1, nextIds.length)),
        }
      }),
    )
    setError(null)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) { setError('请填写策略名称。'); return }
    if (!selectedDeviceIds.length) { setError('请至少选择一台候选存储设备。'); return }
    for (const rule of rules) {
      if (!rule.name.trim()) { setError('请为每条分组备份规则填写名称。'); return }
      if (!rule.deviceIds.length) { setError(`分组规则「${rule.name}」至少需要勾选一台设备。`); return }
    }

    const payload = {
      scope,
      name: trimmedName,
      description: description.trim() || undefined,
      deviceIds: selectedDeviceIds,
      aggregation: selectedDeviceIds.length === 1 ? 'single' as const : aggregation,
      minTotalReplicas: effectiveMinTotal,
      rules: rules.map((r) => ({
        ...(r.id.startsWith('draft_') ? {} : { id: r.id }),
        name: r.name.trim(),
        deviceIds: r.deviceIds,
        minReplicas: Math.min(Math.max(1, r.minReplicas), r.deviceIds.length),
        writeMode: r.writeMode,
      })),
    }

    setBusy(true)
    setError(null)
    try {
      const saved = isEdit && policy
        ? await api.updateStoragePolicy(policy.id, payload)
        : await api.createStoragePolicy(payload)
      toast.success(isEdit ? `已更新存储策略「${saved.name}」。` : `已创建存储策略「${saved.name}」。`)
      onSaved(saved)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const aggregationChoices: StoragePolicy['aggregation'][] =
    selectedDeviceIds.length <= 1 ? ['single'] : ['most_free', 'priority', 'round_robin']

  return (
    <Modal
      title={isEdit ? `编辑存储策略 · ${policy?.name}` : '新建存储与备份策略'}
      wide
      preventClose={busy}
      close={() => { if (!busy) onClose() }}
    >
      <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleSubmit(e)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="storage-field-row">
          <FormField label="策略名称" htmlFor={`${formId}-name`} required>
            <input
              id={`${formId}-name`}
              autoFocus
              disabled={busy}
              placeholder="例如：本地高速盘 + Google 30TB 异步双备"
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null) }}
            />
          </FormField>
          <FormField label="说明" htmlFor={`${formId}-desc`}>
            <input
              id={`${formId}-desc`}
              disabled={busy}
              placeholder="可选，记录备份意图"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </FormField>
        </div>

        <FormField
          label="候选存储设备池"
          required
          hint="勾选参与扩容或备份的设备；选择「按优先级顺序分层」时可调整先后顺序"
        >
          {scopedDevices.length === 0 ? (
            <Notice tone="warning">当前范围内还没有存储设备，请先添加至少一台存储设备。</Notice>
          ) : (
            <div className="storage-pool-list">
              {/* Show selected devices first in priority order, then unselected devices */}
              {[
                ...selectedDeviceIds.map((id) => deviceById.get(id)).filter((d): d is StorageDevice => Boolean(d)),
                ...scopedDevices.filter((d) => !selectedDeviceIds.includes(d.id)),
              ].map((dev) => {
                const selectedIdx = selectedDeviceIds.indexOf(dev.id)
                const isSelected = selectedIdx >= 0
                return (
                  <div key={dev.id} className={`storage-pool-item${isSelected ? ' is-selected' : ''}`}>
                    <CheckboxControl
                      checked={isSelected}
                      disabled={busy}
                      onChange={() => togglePoolDevice(dev.id)}
                    >
                      <span>
                        <strong>{dev.name}</strong>
                        <span className="storage-card-subtitle">
                          {' · '}{driverVisualMeta(dev.driver).shortName}
                          {dev.quota?.freeBytes !== undefined ? ` · 剩余 ${formatBytes(dev.quota.freeBytes)}` : ''}
                        </span>
                      </span>
                    </CheckboxControl>
                    {isSelected && aggregation === 'priority' && selectedDeviceIds.length > 1 ? (
                      <div className="storage-card-actions">
                        <span className="storage-pill">优先级 #{selectedIdx + 1}</span>
                        <Tooltip content="上移优先级">
                          <Button
                            size="sm"
                            variant="quiet"
                            className="icon-button"
                            aria-label={`上移 ${dev.name}`}
                            disabled={busy || selectedIdx === 0}
                            onClick={() => movePoolDevice(selectedIdx, -1)}
                          >
                            <ArrowUp size={13} aria-hidden="true" />
                          </Button>
                        </Tooltip>
                        <Tooltip content="下移优先级">
                          <Button
                            size="sm"
                            variant="quiet"
                            className="icon-button"
                            aria-label={`下移 ${dev.name}`}
                            disabled={busy || selectedIdx === selectedDeviceIds.length - 1}
                            onClick={() => movePoolDevice(selectedIdx, 1)}
                          >
                            <ArrowDown size={13} aria-hidden="true" />
                          </Button>
                        </Tooltip>
                      </div>
                    ) : (
                      <span className={`storage-pill is-${dev.status}`}>
                        <span className="storage-pill-dot" aria-hidden="true" />
                        {dev.status === 'online' ? '在线' : dev.status === 'offline' ? '离线' : dev.status === 'error' ? '异常' : '待配置'}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </FormField>

        {selectedDeviceIds.length > 1 ? (
          <FormField label="多设备合并分配方式">
            <div className="storage-choice-grid">
              {aggregationChoices.map((mode) => {
                const meta = AGGREGATION_META[mode]
                const selected = aggregation === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    className={`storage-choice-card${selected ? ' is-selected' : ''}`}
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => setAggregation(mode)}
                  >
                    <span className="storage-choice-copy">
                      <strong>{meta.label}</strong>
                      <span>{meta.description}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </FormField>
        ) : null}

        <div className="storage-field-row">
          <FormField
            label="最少总副本数"
            htmlFor={`${formId}-replicas`}
            hint={`每写入 1 个文件，平台至少在池内保留 ${effectiveMinTotal} 份完整副本（最多 ${maxReplicas} 份）`}
          >
            <input
              id={`${formId}-replicas`}
              type="number"
              min={1}
              max={maxReplicas}
              disabled={busy || maxReplicas <= 1}
              value={effectiveMinTotal}
              onChange={(e) => setMinTotalReplicas(Math.max(1, Math.min(maxReplicas, Number(e.target.value) || 1)))}
            />
          </FormField>
          <div className="storage-section" style={{ alignContent: 'end' }}>
            <Button
              size="sm"
              variant="default"
              disabled={busy || selectedDeviceIds.length === 0}
              onClick={addRule}
            >
              <Plus size={14} aria-hidden="true" />添加分组备份规则
            </Button>
          </div>
        </div>

        {rules.length > 0 ? (
          <div className="storage-section">
            <div className="storage-section-head">
              <h2>分组备份规则（精细控制不同设备的副本与同步方式）</h2>
            </div>
            {rules.map((rule, idx) => {
              const ruleDeviceNames = rule.deviceIds.map((id) => deviceById.get(id)?.name ?? '未知设备')
              const safeMin = Math.min(Math.max(1, rule.minReplicas), Math.max(1, rule.deviceIds.length))
              return (
                <div key={rule.id} className="storage-rule-card">
                  <div className="storage-rule-card-head">
                    <input
                      aria-label={`规则 ${idx + 1} 名称`}
                      placeholder="例如：本地节点高速盘 / Google 30TB 冷备"
                      disabled={busy}
                      value={rule.name}
                      onChange={(e) => updateRule(idx, { name: e.target.value })}
                    />
                    <Tooltip content="删除这条备份规则">
                      <Button
                        size="sm"
                        variant="quiet"
                        className="icon-button"
                        aria-label={`删除规则 ${rule.name || idx + 1}`}
                        disabled={busy}
                        onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </Button>
                    </Tooltip>
                  </div>
                  <div className="storage-rule-devices" role="group" aria-label="规则包含的设备">
                    {selectedDeviceIds.map((devId) => {
                      const dev = deviceById.get(devId)
                      if (!dev) return null
                      const active = rule.deviceIds.includes(devId)
                      return (
                        <button
                          key={devId}
                          type="button"
                          className="storage-rule-device-chip"
                          aria-pressed={active}
                          disabled={busy}
                          onClick={() => toggleRuleDevice(idx, devId)}
                        >
                          {active ? <Check size={12} aria-hidden="true" /> : null}
                          {dev.name}
                        </button>
                      )
                    })}
                  </div>
                  <div className="storage-field-row">
                    <FormField label="本组最少副本数">
                      <input
                        type="number"
                        aria-label={`规则 ${idx + 1} 最少副本数`}
                        min={1}
                        max={Math.max(1, rule.deviceIds.length)}
                        disabled={busy || rule.deviceIds.length <= 1}
                        value={safeMin}
                        onChange={(e) => updateRule(idx, { minReplicas: Math.max(1, Math.min(rule.deviceIds.length, Number(e.target.value) || 1)) })}
                      />
                    </FormField>
                    <FormField label="写入方式">
                      <div className="storage-scope-switch" role="group" aria-label="备份写入方式">
                        <button
                          type="button"
                          aria-pressed={rule.writeMode === 'sync'}
                          disabled={busy}
                          onClick={() => updateRule(idx, { writeMode: 'sync' })}
                        >
                          实时同步写入
                        </button>
                        <button
                          type="button"
                          aria-pressed={rule.writeMode === 'async'}
                          disabled={busy}
                          onClick={() => updateRule(idx, { writeMode: 'async' })}
                        >
                          后台异步备份
                        </button>
                      </div>
                    </FormField>
                  </div>
                  <p className="storage-rule-preview">
                    {ruleDeviceNames.length > 0
                      ? `在「${ruleDeviceNames.join('、')}」中至少保留 ${safeMin} 份，采用${rule.writeMode === 'sync' ? '实时同步写入（上传完成即落盘）' : '后台异步备份（不阻塞上传速度）'}。`
                      : '请先勾选至少一台设备。'}
                  </p>
                </div>
              )
            })}
          </div>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim() || selectedDeviceIds.length === 0}>
            {busy ? '保存中…' : isEdit ? '保存策略' : '创建策略'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/* ==========================================================================
   3. StorageImplementationModal (Create / Edit Directory Implementation)
   ========================================================================== */
export function StorageImplementationModal({
  api,
  scope,
  policies,
  implementation,
  onClose,
  onSaved,
}: {
  api: PlatformApi
  scope: StorageScope
  policies: readonly StoragePolicy[]
  implementation?: StorageImplementation
  onClose: () => void
  onSaved: (impl: StorageImplementation) => void
}) {
  const toast = useToast()
  const formId = useId()
  const isEdit = Boolean(implementation)
  const scopedPolicies = useMemo(() => policies.filter((p) => p.scope === scope), [policies, scope])

  const [name, setName] = useState(implementation?.name ?? '')
  const [description, setDescription] = useState(implementation?.description ?? '')
  const [policyId, setPolicyId] = useState(implementation?.policyId ?? scopedPolicies[0]?.id ?? '')
  const [dirMode, setDirMode] = useState<'virtual' | 'native'>(implementation?.dirMode ?? 'virtual')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const policyOptions: ChoiceOption<string>[] = scopedPolicies.map((p) => ({
    value: p.id,
    label: p.name,
    description: `${AGGREGATION_META[p.aggregation].shortLabel} · 至少 ${p.minTotalReplicas} 份副本`,
  }))

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!name.trim()) { setError('请填写目录实现名称。'); return }
    if (!policyId) { setError('请选择关联的存储策略。'); return }
    setBusy(true)
    setError(null)
    try {
      const saved = isEdit && implementation
        ? await api.updateStorageImplementation(implementation.id, {
            name: name.trim(),
            description: description.trim() || undefined,
            policyId,
          })
        : await api.createStorageImplementation({
            scope,
            name: name.trim(),
            description: description.trim() || undefined,
            policyId,
            dirMode,
          })
      toast.success(isEdit ? `已更新目录实现「${saved.name}」。` : `已创建目录实现「${saved.name}」。`)
      onSaved(saved)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={isEdit ? `编辑目录实现 · ${implementation?.name}` : '新建目录实现'}
      wide
      preventClose={busy}
      close={() => { if (!busy) onClose() }}
    >
      <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleSubmit(e)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="storage-field-row">
          <FormField label="名称" htmlFor={`${formId}-name`} required>
            <input
              id={`${formId}-name`}
              autoFocus
              disabled={busy}
              placeholder="例如：归档冷备目录实现"
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null) }}
            />
          </FormField>
          <FormField label="绑定存储策略" required>
            <SelectControl
              label="绑定存储策略"
              value={policyId}
              options={policyOptions}
              placeholder="选择存储策略"
              disabled={busy || !policyOptions.length}
              onChange={(val) => { setPolicyId(val); setError(null) }}
            />
          </FormField>
        </div>

        <FormField label="目录结构模式" hint={isEdit ? '目录结构模式创建后不可修改' : undefined}>
          <div className="storage-choice-grid is-two-col">
            {(['virtual', 'native'] as const).map((mode) => {
              const meta = DIR_MODE_META[mode]
              const selected = dirMode === mode
              return (
                <button
                  key={mode}
                  type="button"
                  className={`storage-choice-card${selected ? ' is-selected' : ''}`}
                  aria-pressed={selected}
                  disabled={busy || isEdit}
                  onClick={() => setDirMode(mode)}
                >
                  <span className="storage-card-icon">
                    {mode === 'virtual' ? <Layers size={16} aria-hidden="true" /> : <FolderTree size={16} aria-hidden="true" />}
                  </span>
                  <span className="storage-choice-copy">
                    <strong>{meta.label}</strong>
                    <span>{meta.description}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </FormField>

        <FormField label="说明" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            disabled={busy}
            placeholder="可选，记录目录实现用途"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </FormField>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim() || !policyId}>
            {busy ? '保存中…' : isEdit ? '保存更改' : '创建目录实现'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/* ==========================================================================
   4. StorageVolumeModal (One-Step Personal Volume Wizard + Mount Manager)
   ========================================================================== */
type DraftMount = {
  id: string
  mountPath: string
  implId: string
  subpath: string
}

export function StorageVolumeModal({
  api,
  scope,
  policies,
  implementations,
  volume,
  onClose,
  onSaved,
  onJumpToDevices,
}: {
  api: PlatformApi
  scope: StorageScope
  policies: readonly StoragePolicy[]
  implementations: readonly StorageImplementation[]
  volume?: StorageVolume
  onClose: () => void
  onSaved: (volume: StorageVolume) => void
  onJumpToDevices?: () => void
}) {
  const toast = useToast()
  const formId = useId()
  const isEdit = Boolean(volume)
  const scopedPolicies = useMemo(() => policies.filter((p) => p.scope === scope), [policies, scope])
  const scopedImpls = useMemo(() => implementations.filter((i) => i.scope === scope), [implementations, scope])

  const [name, setName] = useState(volume?.name ?? '')
  const [slug, setSlug] = useState(volume?.slug ?? '')
  const [slugTouched, setSlugTouched] = useState(isEdit)
  const [description, setDescription] = useState(volume?.description ?? '')
  const [createMode, setCreateMode] = useState<'quick' | 'existing'>(() =>
    scopedPolicies.length > 0 ? 'quick' : 'existing',
  )
  const [selectedPolicyId, setSelectedPolicyId] = useState(scopedPolicies[0]?.id ?? '')
  const [dirMode, setDirMode] = useState<'virtual' | 'native'>('virtual')
  const [rootImplId, setRootImplId] = useState(volume?.rootImplId ?? scopedImpls[0]?.id ?? '')
  const [rootSubpath, setRootSubpath] = useState(volume?.rootSubpath ?? '/')
  const [mounts, setMounts] = useState<DraftMount[]>(() =>
    (volume?.mounts ?? []).map((m) => ({ ...m })),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountSeq = useRef(0)

  const policyOptions: ChoiceOption<string>[] = scopedPolicies.map((p) => ({
    value: p.id,
    label: p.name,
    description: `${AGGREGATION_META[p.aggregation].shortLabel} · 至少 ${p.minTotalReplicas} 份副本`,
  }))

  const implOptions: ChoiceOption<string>[] = scopedImpls.map((impl) => ({
    value: impl.id,
    label: impl.name,
    description: DIR_MODE_META[impl.dirMode].label,
  }))

  const allMountImplOptions: ChoiceOption<string>[] = scopedImpls.map((impl) => ({
    value: impl.id,
    label: impl.name,
    description: `${DIR_MODE_META[impl.dirMode].shortLabel} · ${impl.scope === 'global' ? '全局' : '私人'}`,
  }))

  function addMount() {
    mountSeq.current += 1
    setMounts((prev) => [
      ...prev,
      {
        id: `draft_mount_${mountSeq.current}`,
        mountPath: prev.length === 0 ? '/archive' : `/mount-${prev.length + 1}`,
        implId: scopedImpls[0]?.id ?? '',
        subpath: '/',
      },
    ])
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    const cleanSlug = sanitizeStorageSlug(slug || trimmedName) || `vol-${Date.now().toString(36)}`
    if (!trimmedName) { setError('请填写空间卷名称。'); return }

    const normalizedMounts = mounts
      .filter((m) => m.mountPath.trim() && m.implId)
      .map((m) => ({
        ...(m.id.startsWith('draft_mount_') ? {} : { id: m.id }),
        mountPath: normalizeStoragePath(m.mountPath.trim()),
        implId: m.implId,
        subpath: normalizeStoragePath(m.subpath.trim() || '/'),
      }))

    for (const m of normalizedMounts) {
      if (m.mountPath === '/') {
        setError('子目录挂载路径不能为根目录 /，请填写如 /archive。')
        return
      }
    }

    setBusy(true)
    setError(null)
    try {
      if (isEdit && volume) {
        const saved = await api.updateStorageVolume(volume.id, {
          name: trimmedName,
          description: description.trim() || undefined,
          mounts: normalizedMounts,
        })
        toast.success(`已更新存储空间「${saved.name}」。`)
        onSaved(saved)
        return
      }

      let resolvedImplId = rootImplId
      let autoCreatedImplId: string | null = null
      if (createMode === 'quick') {
        if (!selectedPolicyId) {
          setError('请先选择一条存储策略。')
          setBusy(false)
          return
        }
        const createdImpl = await api.createStorageImplementation({
          scope,
          name: `${trimmedName} · 目录实现`,
          policyId: selectedPolicyId,
          dirMode,
        })
        resolvedImplId = createdImpl.id
        autoCreatedImplId = createdImpl.id
      }
      if (!resolvedImplId) {
        setError('请选择或创建目录实现。')
        setBusy(false)
        return
      }

      try {
        const created = await api.createStorageVolume({
          scope,
          kind: scope === 'personal' ? 'personal_volume' : undefined,
          name: trimmedName,
          slug: cleanSlug,
          description: description.trim() || undefined,
          rootImplId: resolvedImplId,
          rootSubpath: normalizeStoragePath(rootSubpath.trim() || '/'),
          mounts: normalizedMounts,
        })
        toast.success(`已创建存储空间「${created.name}」。`)
        onSaved(created)
      } catch (volumeErr) {
        if (autoCreatedImplId) {
          await api.deleteStorageImplementation(autoCreatedImplId).catch(() => undefined)
        }
        throw volumeErr
      }
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const noPoliciesYet = !isEdit && scopedPolicies.length === 0 && scopedImpls.length === 0

  return (
    <Modal
      title={isEdit ? `空间卷设置与挂载 · ${volume?.name}` : (scope === 'personal' ? '新建私人存储卷' : '新建全局存储卷')}
      wide
      preventClose={busy}
      close={() => { if (!busy) onClose() }}
    >
      <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleSubmit(e)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        {noPoliciesYet ? (
          <Notice tone="info">
            <span>创建私人存储卷前，需先添加至少一台存储设备（例如你的电脑 Node 节点或 Google Drive 30TB）并创建一条存储策略。</span>
            {onJumpToDevices ? (
              <Button size="sm" variant="primary" onClick={() => { onClose(); onJumpToDevices() }}>
                前往添加存储设备
              </Button>
            ) : null}
          </Notice>
        ) : null}

        <div className="storage-field-row">
          <FormField label="空间名称" htmlFor={`${formId}-name`} required>
            <input
              id={`${formId}-name`}
              autoFocus
              disabled={busy}
              placeholder="例如：个人媒体库 / 归档盘"
              value={name}
              onChange={(e) => {
                const next = e.target.value
                setName(next)
                if (!slugTouched) setSlug(sanitizeStorageSlug(next))
                setError(null)
              }}
            />
          </FormField>
          <FormField
            label="WebDAV 路径标识"
            htmlFor={`${formId}-slug`}
            hint="将挂载为 /dav/<标识>/，仅支持小写字母、数字和短横线"
          >
            <input
              id={`${formId}-slug`}
              className="mono"
              disabled={busy || isEdit}
              placeholder="my-drive"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true)
                setSlug(sanitizeStorageSlug(e.target.value))
              }}
            />
          </FormField>
        </div>

        <FormField label="说明" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            disabled={busy}
            placeholder="可选，记录这个空间主要存放的内容"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </FormField>

        {!isEdit && !noPoliciesYet ? (
          <>
            {scopedImpls.length > 0 && scopedPolicies.length > 0 ? (
              <div className="storage-scope-switch" role="group" aria-label="创建方式">
                <button
                  type="button"
                  aria-pressed={createMode === 'quick'}
                  onClick={() => setCreateMode('quick')}
                >
                  基于存储策略快速创建
                </button>
                <button
                  type="button"
                  aria-pressed={createMode === 'existing'}
                  onClick={() => setCreateMode('existing')}
                >
                  复用已有目录实现
                </button>
              </div>
            ) : null}

            {createMode === 'quick' ? (
              <>
                <FormField label="选择存储与备份策略" required>
                  <SelectControl
                    label="选择存储与备份策略"
                    value={selectedPolicyId}
                    options={policyOptions}
                    placeholder="选择策略"
                    disabled={busy || !policyOptions.length}
                    onChange={(val) => { setSelectedPolicyId(val); setError(null) }}
                  />
                </FormField>
                <FormField label="目录结构模式">
                  <div className="storage-choice-grid is-two-col">
                    {(['virtual', 'native'] as const).map((mode) => {
                      const meta = DIR_MODE_META[mode]
                      const selected = dirMode === mode
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`storage-choice-card${selected ? ' is-selected' : ''}`}
                          aria-pressed={selected}
                          disabled={busy}
                          onClick={() => setDirMode(mode)}
                        >
                          <span className="storage-card-icon">
                            {mode === 'virtual' ? <Layers size={16} aria-hidden="true" /> : <FolderTree size={16} aria-hidden="true" />}
                          </span>
                          <span className="storage-choice-copy">
                            <strong>{meta.label}</strong>
                            <span>{meta.description}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </FormField>
              </>
            ) : (
              <div className="storage-field-row">
                <FormField label="绑定目录实现" required>
                  <SelectControl
                    label="绑定目录实现"
                    value={rootImplId}
                    options={implOptions}
                    placeholder="选择目录实现"
                    disabled={busy || !implOptions.length}
                    onChange={(val) => { setRootImplId(val); setError(null) }}
                  />
                </FormField>
                <FormField label="根子路径" htmlFor={`${formId}-subpath`} hint="默认 / 表示从根目录开始">
                  <input
                    id={`${formId}-subpath`}
                    className="mono"
                    disabled={busy}
                    value={rootSubpath}
                    onChange={(e) => setRootSubpath(e.target.value)}
                  />
                </FormField>
              </div>
            )}
          </>
        ) : null}

        {allMountImplOptions.length > 0 ? (
          <details className="storage-advanced-disclosure" open={isEdit || mounts.length > 0}>
            <summary>子目录挂载（Mounts，可将冷备盘或云网盘挂载到任意子目录）</summary>
            <div className="storage-advanced-body">
              {mounts.length === 0 ? (
                <p className="storage-card-subtitle">尚未添加子目录挂载。你可以把另一套存储实现（例如 Google 30TB 冷备目录）挂载到本空间的 <code>/archive</code>。</p>
              ) : (
                mounts.map((mount, idx) => (
                  <div key={mount.id} className="storage-mount-row">
                    <FormField label="挂载路径">
                      <input
                        className="mono"
                        aria-label={`挂载路径 ${idx + 1}`}
                        placeholder="/archive"
                        disabled={busy}
                        value={mount.mountPath}
                        onChange={(e) => setMounts((prev) => prev.map((m, i) => (i === idx ? { ...m, mountPath: e.target.value } : m)))}
                      />
                    </FormField>
                    <FormField label="目标目录实现">
                      <SelectControl
                        label={`目标目录实现 ${idx + 1}`}
                        value={mount.implId}
                        options={allMountImplOptions}
                        disabled={busy}
                        onChange={(val) => setMounts((prev) => prev.map((m, i) => (i === idx ? { ...m, implId: val } : m)))}
                      />
                    </FormField>
                    <FormField label="源子路径">
                      <input
                        className="mono"
                        aria-label={`源子路径 ${idx + 1}`}
                        placeholder="/"
                        disabled={busy}
                        value={mount.subpath}
                        onChange={(e) => setMounts((prev) => prev.map((m, i) => (i === idx ? { ...m, subpath: e.target.value } : m)))}
                      />
                    </FormField>
                    <Tooltip content="移除此挂载点">
                      <Button
                        size="sm"
                        variant="quiet"
                        className="icon-button"
                        aria-label={`移除挂载 ${mount.mountPath}`}
                        disabled={busy}
                        onClick={() => setMounts((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </Button>
                    </Tooltip>
                  </div>
                ))
              )}
              <div>
                <Button size="sm" variant="default" disabled={busy} onClick={addMount}>
                  <Plus size={14} aria-hidden="true" />添加子目录挂载
                </Button>
              </div>
            </div>
          </details>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || noPoliciesYet || !name.trim()}>
            {busy ? '保存中…' : isEdit ? '保存设置' : '创建存储卷'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/* ==========================================================================
   5. StorageMirrorModal (Create / Edit HTTP Mirror Download Station)
   ========================================================================== */
export function StorageMirrorModal({
  api,
  scope,
  volumes,
  mirror,
  initialVolumeId,
  initialBasePath,
  onClose,
  onSaved,
}: {
  api: PlatformApi
  scope?: StorageScope
  volumes: readonly StorageVolume[]
  mirror?: MirrorPublication
  initialVolumeId?: string
  initialBasePath?: string
  onClose: () => void
  onSaved: (mirror: MirrorPublication) => void
}) {
  const toast = useToast()
  const formId = useId()
  const isEdit = Boolean(mirror)

  const [title, setTitle] = useState(mirror?.title ?? '')
  const [slug, setSlug] = useState(mirror?.slug ?? '')
  const [slugTouched, setSlugTouched] = useState(isEdit)
  const [description, setDescription] = useState(mirror?.description ?? '')
  const [volumeId, setVolumeId] = useState(mirror?.volumeId ?? initialVolumeId ?? volumes[0]?.id ?? '')
  const [basePath, setBasePath] = useState(mirror?.basePath ?? initialBasePath ?? '/')
  const [visibility, setVisibility] = useState<'public' | 'authenticated'>(mirror?.visibility ?? 'public')
  const [enabled, setEnabled] = useState(mirror?.enabled ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const volumeOptions: ChoiceOption<string>[] = volumes.map((v) => ({
    value: v.id,
    label: v.name,
    description: v.webdavPath,
  }))

  const previewSlug = sanitizeStorageSlug(slug || title) || 'my-mirror'
  const previewUrl = useMemo(() => {
    try {
      return storageMirrorUrl(api.origin, previewSlug, '/')
    } catch {
      return `${api.origin}/mirrors/${previewSlug}/`
    }
  }, [api.origin, previewSlug])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const cleanTitle = title.trim()
    const cleanSlug = sanitizeStorageSlug(slug || cleanTitle)
    if (!cleanTitle) { setError('请填写镜像站名称。'); return }
    if (!cleanSlug) { setError('请填写合法的访问路径标识（字母、数字或短横线）。'); return }
    if (!volumeId) { setError('请选择要发布的源存储空间。'); return }

    let normalizedBase: string
    try {
      normalizedBase = normalizeStoragePath(basePath.trim() || '/')
    } catch (caught) {
      setError(errorMessage(caught))
      return
    }

    setBusy(true)
    setError(null)
    try {
      const payload = {
        ...(scope ? { scope } : {}),
        slug: cleanSlug,
        title: cleanTitle,
        description: description.trim() || undefined,
        volumeId,
        basePath: normalizedBase,
        visibility,
        enabled,
      }
      const saved = isEdit && mirror
        ? await api.updateStorageMirror(mirror.id, payload)
        : await api.createStorageMirror(payload)
      toast.success(isEdit ? `已更新镜像站「${saved.title}」。` : `镜像站「${saved.title}」已发布。`)
      onSaved(saved)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={isEdit ? `编辑镜像站 · ${mirror?.title}` : '发布至 HTTP 镜像下载站'}
      wide
      preventClose={busy}
      close={() => { if (!busy) onClose() }}
    >
      <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleSubmit(e)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="storage-field-row">
          <FormField label="镜像站标题" htmlFor={`${formId}-title`} required>
            <input
              id={`${formId}-title`}
              autoFocus
              disabled={busy}
              placeholder="例如：内部安装包与镜像仓库"
              value={title}
              onChange={(e) => {
                const next = e.target.value
                setTitle(next)
                if (!slugTouched) setSlug(sanitizeStorageSlug(next))
                setError(null)
              }}
            />
          </FormField>
          <FormField label="访问路径标识 (Slug)" htmlFor={`${formId}-slug`} required>
            <input
              id={`${formId}-slug`}
              className="mono"
              disabled={busy}
              placeholder="releases"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true)
                setSlug(sanitizeStorageSlug(e.target.value))
                setError(null)
              }}
            />
          </FormField>
        </div>

        <div className="storage-code-box">
          <code>{previewUrl}</code>
          <span className="storage-pill">自动提供目录索引、断点续传与 .sha256 校验</span>
        </div>

        <div className="storage-field-row">
          <FormField label="来源存储空间" required>
            <SelectControl
              label="来源存储空间"
              value={volumeId}
              options={volumeOptions}
              disabled={busy || !volumeOptions.length}
              onChange={(val) => { setVolumeId(val); setError(null) }}
            />
          </FormField>
          <FormField label="发布目录路径" htmlFor={`${formId}-base`} hint="该目录及其子目录将映射到镜像站根目录">
            <input
              id={`${formId}-base`}
              className="mono"
              disabled={busy}
              placeholder="/"
              value={basePath}
              onChange={(e) => setBasePath(e.target.value)}
            />
          </FormField>
        </div>

        <FormField label="访问权限">
          <div className="storage-choice-grid is-two-col">
            <button
              type="button"
              className={`storage-choice-card${visibility === 'public' ? ' is-selected' : ''}`}
              aria-pressed={visibility === 'public'}
              disabled={busy}
              onClick={() => setVisibility('public')}
            >
              <span className="storage-card-icon accent-node"><Globe size={16} aria-hidden="true" /></span>
              <span className="storage-choice-copy">
                <strong>公开免登录</strong>
                <span>任何人可通过链接浏览目录，或直接使用 curl / wget 下载。</span>
              </span>
            </button>
            <button
              type="button"
              className={`storage-choice-card${visibility === 'authenticated' ? ' is-selected' : ''}`}
              aria-pressed={visibility === 'authenticated'}
              disabled={busy}
              onClick={() => setVisibility('authenticated')}
            >
              <span className="storage-card-icon"><Lock size={16} aria-hidden="true" /></span>
              <span className="storage-choice-copy">
                <strong>需账号或令牌</strong>
                <span>仅已登录平台账号，或携带个人访问令牌 (PAT) 的客户端可访问。</span>
              </span>
            </button>
          </div>
        </FormField>

        <FormField label="简介" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            disabled={busy}
            placeholder="可选，展示在镜像站首页的说明文字"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </FormField>

        <SwitchControl checked={enabled} disabled={busy} onChange={(e) => setEnabled(e.target.checked)}>
          立即启用此镜像下载站
        </SwitchControl>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !title.trim() || !volumeId}>
            {busy ? '发布中…' : isEdit ? '保存更改' : '立即发布'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/* ==========================================================================
   6. RegisterDriveSkillModal (Register a Drive Folder as Cloud $skill)
   ========================================================================== */
export function RegisterDriveSkillModal({
  api,
  volume,
  folderPath,
  folderName,
  projects,
  onClose,
  onRegistered,
}: {
  api: PlatformApi
  volume: StorageVolume
  folderPath: string
  folderName: string
  projects: readonly Project[]
  onClose: () => void
  onRegistered: (skill: CloudSkillDetail) => void
}) {
  const toast = useToast()
  const formId = useId()
  const writableProjects = useMemo(
    () => projects.filter((p) => canCreateProjectSession(p.myRole)),
    [projects],
  )
  const defaultProjectId = useMemo(() => {
    if (volume.projectId && writableProjects.some((p) => p.id === volume.projectId)) {
      return volume.projectId
    }
    return ''
  }, [volume.projectId, writableProjects])

  const [name, setName] = useState(folderName)
  const [slug, setSlug] = useState(() => normalizeCloudSkillSlug(folderName) || 'my-skill')
  const [slugTouched, setSlugTouched] = useState(false)
  const [description, setDescription] = useState('')
  const [projectId, setProjectId] = useState(defaultProjectId)
  const [createSkillMdIfMissing, setCreateSkillMdIfMissing] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const scopeOptions: ChoiceOption<string>[] = volume.projectId
    ? writableProjects
        .filter((p) => p.id === volume.projectId)
        .map((p) => ({ value: p.id, label: `项目共享 · ${p.name}` }))
    : [{ value: '', label: '个人云端 Skill（仅自己可在对话中使用）' }]

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const cleanName = name.trim()
    const cleanSlug = normalizeCloudSkillSlug(slug)
    if (!cleanName) { setError('请填写 Skill 名称。'); return }
    if (!validCloudSkillSlug(cleanSlug)) {
      setError('调用指令须为 1–64 个小写字母、数字或连字符，且首尾须为字母或数字。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const skill = await api.registerStorageSkill(volume.id, {
        path: folderPath,
        slug: cleanSlug,
        name: cleanName,
        description: description.trim() || undefined,
        ...(projectId ? { projectId } : {}),
        createSkillMdIfMissing,
      })
      toast.success(`已将目录注册为云端技能 $${skill.slug}，对话输入 $${skill.slug} 即可按需调用。`)
      onRegistered(skill)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="注册为云端 $skill"
      preventClose={busy}
      close={() => { if (!busy) onClose() }}
    >
      <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleSubmit(e)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="storage-rule-summary-item">
          <span>
            <FolderGit2 size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 5 }} />
            绑定目录：<strong>{volume.name}</strong> · <code className="mono">{folderPath}</code>
          </span>
        </div>

        <div className="storage-field-row">
          <FormField label="Skill 名称" htmlFor={`${formId}-name`} required>
            <input
              id={`${formId}-name`}
              autoFocus
              disabled={busy}
              placeholder="例如：代码审查助手"
              value={name}
              onChange={(e) => {
                const next = e.target.value
                setName(next)
                if (!slugTouched) setSlug(normalizeCloudSkillSlug(next))
                setError(null)
              }}
            />
          </FormField>
          <FormField label="调用指令" htmlFor={`${formId}-slug`} required hint="对话中输入 $指令名 触发">
            <div className="cloud-skill-slug-field">
              <span>$</span>
              <input
                id={`${formId}-slug`}
                disabled={busy}
                placeholder="code-review"
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true)
                  setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
                  setError(null)
                }}
              />
            </div>
          </FormField>
        </div>

        <FormField label="用途简介" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            disabled={busy}
            placeholder="一句话说明这个 Skill 适用的场景"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </FormField>

        <FormField label="归属范围">
          <SelectControl
            label="归属范围"
            value={projectId}
            options={scopeOptions}
            disabled={busy}
            onChange={setProjectId}
          />
        </FormField>

        <CheckboxControl
          checked={createSkillMdIfMissing}
          disabled={busy}
          onChange={(e) => setCreateSkillMdIfMissing(e.target.checked)}
        >
          如果目录下缺少 SKILL.md，自动生成标准模板文件
        </CheckboxControl>

        <p className="storage-card-subtitle">
          注册后，你通过网盘、WebDAV 或本地硬盘直接修改此文件夹中的任何文件，下次在对话中调用时会自动同步最新内容。
        </p>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim() || !slug.trim()}>
            <Sparkles size={14} aria-hidden="true" />{busy ? '注册中…' : '确认注册'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/* ==========================================================================
   7. WebDavMountModal (WebDAV & CLI Connection Popover / Guide)
   ========================================================================== */
export function WebDavMountModal({
  origin,
  volume,
  onClose,
}: {
  origin: string
  volume: StorageVolume
  onClose: () => void
}) {
  const toast = useToast()
  const [clientTab, setClientTab] = useState<'windows' | 'macos' | 'rclone'>('windows')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const volumeUrl = useMemo(() => {
    try {
      return storageWebdavUrl(origin, volume.slug)
    } catch {
      return `${origin.replace(/\/+$/, '')}${volume.webdavPath}`
    }
  }, [origin, volume.slug, volume.webdavPath])

  const rootUrl = useMemo(() => storageWebdavUrl(origin), [origin])

  async function copy(key: string, text: string, label: string) {
    const ok = await copyTextToClipboard(text)
    if (ok) {
      setCopiedKey(key)
      toast.success(`已复制${label}。`)
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800)
    } else {
      toast.error('剪贴板不可用，请手动复制。')
    }
  }

  const rcloneSnippet = `rclone config create aibuilder webdav url=${volumeUrl} vendor=other user=<你的邮箱> pass=<个人访问令牌>\nrclone mount aibuilder: ./aibuilder-drive --vfs-cache-mode writes`

  return (
    <Modal title={`挂载与外部访问 · ${volume.name}`} wide dismissOnBackdrop close={onClose}>
      <div className="dialog-body storage-modal-form">
        <FormField label="当前空间 WebDAV 地址" hint="在系统文件管理器、群晖或 rclone 中直接映射为本地网络磁盘">
          <div className="storage-code-box">
            <code>{volumeUrl}</code>
            <Button size="sm" variant="quiet" onClick={() => void copy('vol', volumeUrl, '空间 WebDAV 地址')}>
              {copiedKey === 'vol' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copiedKey === 'vol' ? '已复制' : '复制'}
            </Button>
          </div>
        </FormField>

        <FormField label="全空间聚合根地址" hint="一次挂载即可在同一盘符下看到你有权访问的所有个人盘与项目盘">
          <div className="storage-code-box">
            <code>{rootUrl}</code>
            <Button size="sm" variant="quiet" onClick={() => void copy('root', rootUrl, 'WebDAV 根地址')}>
              {copiedKey === 'root' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copiedKey === 'root' ? '已复制' : '复制'}
            </Button>
          </div>
        </FormField>

        <Notice tone="info">
          身份验证：用户名填写你的登录邮箱，密码填写在「账户 → 访问令牌」中创建的个人访问令牌 (PAT)，请确保勾选文件读写权限。
        </Notice>

        <div className="storage-section">
          <div className="storage-scope-switch" role="tablist" aria-label="客户端挂载方式">
            <button type="button" role="tab" aria-selected={clientTab === 'windows'} aria-pressed={clientTab === 'windows'} onClick={() => setClientTab('windows')}>
              Windows 资源管理器
            </button>
            <button type="button" role="tab" aria-selected={clientTab === 'macos'} aria-pressed={clientTab === 'macos'} onClick={() => setClientTab('macos')}>
              macOS 访达 (Finder)
            </button>
            <button type="button" role="tab" aria-selected={clientTab === 'rclone'} aria-pressed={clientTab === 'rclone'} onClick={() => setClientTab('rclone')}>
              rclone 命令行
            </button>
          </div>

          {clientTab === 'windows' ? (
            <div className="storage-code-box">
              <pre>{`1. 打开「此电脑」，点击顶部「映射网络驱动器」\n2. 文件夹填入：${volumeUrl}\n3. 勾选「使用其他凭据连接」，输入登录邮箱与个人访问令牌 (PAT)\n提示：也可以使用 RaiDrive 或 rclone 获得更稳定的大文件断点续传体验。`}</pre>
            </div>
          ) : clientTab === 'macos' ? (
            <div className="storage-code-box">
              <pre>{`1. 打开访达 (Finder)，按快捷键 Command + K（前往 → 连接服务器）\n2. 服务器地址填入：${volumeUrl}\n3. 选择「注册用户」，输入登录邮箱与个人访问令牌 (PAT) 即可像本地硬盘一样拖拽读写。`}</pre>
            </div>
          ) : (
            <div className="storage-code-box">
              <pre>{rcloneSnippet}</pre>
              <Button size="sm" variant="quiet" onClick={() => void copy('rclone', rcloneSnippet, 'rclone 命令')}>
                {copiedKey === 'rclone' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                {copiedKey === 'rclone' ? '已复制' : '复制'}
              </Button>
            </div>
          )}
        </div>

        <div className="dialog-actions">
          <Button variant="primary" onClick={onClose}>完成</Button>
        </div>
      </div>
    </Modal>
  )
}
