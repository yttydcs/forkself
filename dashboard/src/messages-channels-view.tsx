import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  GitBranch,
  History,
  KeyRound,
  Link2,
  Menu,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { CheckboxControl, FieldHelpTooltip, FormField, SwitchControl } from './form-controls'
import { Badge, Checkbox, Input, Switch, UIButton } from '@/components/ui'
import type {
  ChannelCapabilityPreferences,
  ChannelConfig,
  ChannelProvider,
  ChannelSendRecord,
  IdentityBinding,
  IdentityBindingChallenge,
  IdentityBindingProvider,
  LegacyTopologyEdge,
  MessageChannel,
  MessageRoute,
} from './message-contract'
import {
  buildChannelHookUrl,
  channelConnectionStatusLabels,
  channelProviderDescriptions,
  channelProviderLabels,
  channelProviders,
  identityBindingProviders,
} from './message-contract'
import {
  DeliveryClassBadge,
  ProviderIcon,
  StatusDot,
  channelStatusDotTitle,
  channelVisualTone,
  formatScopeBadge,
} from './messages-icons'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { useToast } from './toast'
import type { Project } from './types'
import { Button, ConfirmDialog, Modal, Notice, time } from './ui'
import { errorMessage } from './use-platform'

type ChannelDraft = {
  name: string
  description: string
  inboundEnabled: boolean
  outboundEnabled: boolean
  capabilityPreferences: ChannelCapabilityPreferences
  capabilityPreferencesDirty: boolean
  exclusiveInbound: boolean
  config: ChannelConfig
}

function draftFromChannel(channel: MessageChannel): ChannelDraft {
  return {
    name: channel.name,
    description: channel.description,
    inboundEnabled: channel.inboundEnabled,
    outboundEnabled: channel.outboundEnabled,
    capabilityPreferences: { ...(channel.capabilityPreferences ?? {}) },
    capabilityPreferencesDirty: false,
    exclusiveInbound: Boolean(channel.exclusiveInbound),
    config: { ...channel.config },
  }
}

const sendOpLabels: Record<'send' | 'update' | 'reply', string> = {
  send: '发送消息',
  update: '回写更新',
  reply: '回复线程',
}

type Props = {
  api: PlatformApi
  channelId?: string
  channels: readonly MessageChannel[]
  routes: readonly MessageRoute[]
  legacyEdges: readonly LegacyTopologyEdge[]
  projects: readonly Project[]
  loading: boolean
  loadError: string | null
  onRefresh: () => void
  onOpenDrawer?: () => void
  onSelectChannel: (channelId?: string) => void
  onSelectRoute: (routeId: string) => void
  onChannelsMutated: (next: { created?: MessageChannel; updated?: MessageChannel; deletedId?: string }) => void
}

export function MessagesChannelsView({
  api,
  channelId,
  channels,
  routes,
  legacyEdges,
  projects,
  loading,
  loadError,
  onRefresh,
  onOpenDrawer,
  onSelectChannel,
  onSelectRoute,
  onChannelsMutated,
}: Props) {
  const toast = useToast()
  const createFormId = useId()
  const editFormId = useId()
  const bindFormId = useId()

  const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
  const selectedChannel = channelId ? channels.find((c) => c.id === channelId) ?? null : null
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const writableProjects = useMemo(
    () => projects.filter((p) => ['owner', 'admin', 'editor'].includes(p.myRole)),
    [projects],
  )
  const scopeOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      ...(isSiteAdmin ? [{ value: 'system', label: '系统全局渠道' }] : []),
      { value: 'personal', label: '个人渠道' },
      ...writableProjects.map((p) => ({ value: `project:${p.id}`, label: `项目 · ${p.name}` })),
    ],
    [isSiteAdmin, writableProjects],
  )

  // Parent node: Inline Create Channel state
  const [createScopeKey, setCreateScopeKey] = useState('personal')
  const [createProvider, setCreateProvider] = useState<ChannelProvider>('feishu')
  const [createName, setCreateName] = useState('')
  const [createDesc, setCreateDesc] = useState('')
  const [createInbound, setCreateInbound] = useState(true)
  const [createOutbound, setCreateOutbound] = useState(true)
  const [createStreamMode, setCreateStreamMode] = useState(true)
  const [createCardCallbackPref, setCreateCardCallbackPref] = useState<boolean | undefined>(undefined)
  const [createUpdateCardPref, setCreateUpdateCardPref] = useState<boolean | undefined>(undefined)
  const [createExclusiveInbound, setCreateExclusiveInbound] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // Leaf node: Single-channel editor state
  const [draft, setDraft] = useState<ChannelDraft | null>(() =>
    selectedChannel ? draftFromChannel(selectedChannel) : null,
  )
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testModalOpen, setTestModalOpen] = useState(false)
  const [testText, setTestText] = useState('来自 AI Builder 的渠道测试消息')
  const [testTo, setTestTo] = useState('')
  const [copiedHook, setCopiedHook] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // Channel Send History (GET /api/v1/channels/{id}/sends)
  const [sends, setSends] = useState<ChannelSendRecord[]>([])
  const [sendsLoading, setSendsLoading] = useState(false)
  const [sendsError, setSendsError] = useState<string | null>(null)

  // External Identity Bindings & Feishu Challenge
  const [bindings, setBindings] = useState<IdentityBinding[]>([])
  const [bindingsLoading, setBindingsLoading] = useState(false)
  const [bindingsError, setBindingsError] = useState<string | null>(null)
  const [challenge, setChallenge] = useState<IdentityBindingChallenge | null>(null)
  const [challengeBusy, setChallengeBusy] = useState(false)
  const [challengeError, setChallengeError] = useState<string | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)
  const [newExternalId, setNewExternalId] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [bindingBusy, setBindingBusy] = useState(false)
  const [deletingBindingId, setDeletingBindingId] = useState<string | null>(null)

  useEffect(() => {
    if (!selectedChannel) {
      setDraft(null)
      return
    }
    setDraft(draftFromChannel(selectedChannel))
  }, [selectedChannel?.id, selectedChannel?.version])

  // Clear challenge state when switching channels
  useEffect(() => {
    setChallenge(null)
    setChallengeError(null)
    setCopiedCode(false)
  }, [selectedChannel?.id])

  const showIdentitySection = Boolean(
    selectedChannel &&
      (selectedChannel.provider === 'feishu' ||
        (isSiteAdmin && (identityBindingProviders as readonly string[]).includes(selectedChannel.provider))),
  )

  const reloadSends = useCallback(
    async (id: string, signal?: AbortSignal) => {
      if (api.hasLegacyCredential) return
      setSendsLoading(true)
      setSendsError(null)
      try {
        const res = await api.listChannelSends(id, { limit: 50 }, signal)
        if (!signal?.aborted) setSends(res.sends)
      } catch (caught) {
        if (!signal?.aborted) setSendsError(errorMessage(caught))
      } finally {
        if (!signal?.aborted) setSendsLoading(false)
      }
    },
    [api],
  )

  useEffect(() => {
    if (!selectedChannel) {
      setSends([])
      setSendsError(null)
      return
    }
    const controller = new AbortController()
    void reloadSends(selectedChannel.id, controller.signal)
    return () => controller.abort()
  }, [selectedChannel?.id, reloadSends])

  const reloadBindings = useCallback(
    async (signal?: AbortSignal) => {
      if (!showIdentitySection || api.hasLegacyCredential) return
      setBindingsLoading(true)
      setBindingsError(null)
      try {
        const res = await api.listIdentityBindings(signal)
        if (!signal?.aborted) setBindings(res.bindings)
      } catch (caught) {
        if (!signal?.aborted) setBindingsError(errorMessage(caught))
      } finally {
        if (!signal?.aborted) setBindingsLoading(false)
      }
    },
    [api, showIdentitySection],
  )

  useEffect(() => {
    if (!selectedChannel || !showIdentitySection) {
      setBindings([])
      setBindingsError(null)
      return
    }
    const controller = new AbortController()
    void reloadBindings(controller.signal)
    return () => controller.abort()
  }, [selectedChannel?.id, showIdentitySection, reloadBindings])

  // Reverse view: routes and legacy edges bound to this channel
  const boundRoutes = useMemo(() => {
    if (!selectedChannel) return []
    return routes.filter(
      (route) =>
        route.targets.some((t) => t.targetKind === 'channel' && t.targetId === selectedChannel.id) ||
        (selectedChannel.eventSourceId &&
          route.sources.some((s) => s.sourceKind === 'event_source' && s.sourceRef === selectedChannel.eventSourceId)),
    )
  }, [routes, selectedChannel])

  const boundLegacyEdges = useMemo(() => {
    if (!selectedChannel) return []
    return legacyEdges.filter(
      (edge) =>
        (edge.targetKind === 'channel' && edge.targetId === selectedChannel.id) ||
        (selectedChannel.eventSourceId && edge.sourceId === selectedChannel.eventSourceId),
    )
  }, [legacyEdges, selectedChannel])

  const channelBindings = useMemo(() => {
    if (!selectedChannel) return []
    return bindings.filter((b) => {
      if (b.provider !== selectedChannel.provider) return false
      if (selectedChannel.config.appId && b.appId && b.appId !== selectedChannel.config.appId) return false
      return true
    })
  }, [bindings, selectedChannel])

  async function handleCreateChannel(event: FormEvent) {
    event.preventDefault()
    if (creating) return
    if (!createName.trim()) {
      setCreateError('请填写渠道名称。')
      return
    }
    if (!createInbound && !createOutbound) {
      setCreateError('请至少启用「接收消息」或「发送消息」之一。')
      return
    }
    const isSystem = createScopeKey === 'system'
    const isProject = createScopeKey.startsWith('project:')
    const projectId = isProject ? createScopeKey.slice('project:'.length) : undefined
    const initConfig: ChannelConfig =
      createProvider === 'feishu' || createProvider === 'dingtalk'
        ? { streamMode: createStreamMode }
        : createProvider === 'email'
          ? { imapPort: 993, imapTls: true, smtpPort: 465 }
          : {}

    const explicitPrefs: ChannelCapabilityPreferences = {}
    if (createProvider === 'feishu') {
      if (createCardCallbackPref !== undefined) explicitPrefs.cardCallback = createCardCallbackPref
      if (createUpdateCardPref !== undefined) explicitPrefs.updateCard = createUpdateCardPref
    }
    const hasExplicitPrefs = Object.keys(explicitPrefs).length > 0

    setCreating(true)
    setCreateError(null)
    try {
      const res = await api.createChannel({
        scope: isSystem ? 'system' : isProject ? 'project' : 'personal',
        ...(projectId ? { projectId } : {}),
        name: createName.trim(),
        ...(createDesc.trim() ? { description: createDesc.trim() } : {}),
        provider: createProvider,
        inboundEnabled: createInbound,
        outboundEnabled: createOutbound,
        ...(hasExplicitPrefs ? { capabilityPreferences: explicitPrefs } : {}),
        exclusiveInbound: createExclusiveInbound,
        config: initConfig,
      })
      setCreateName('')
      setCreateDesc('')
      setCreateCardCallbackPref(undefined)
      setCreateUpdateCardPref(undefined)
      onChannelsMutated({ created: res.channel })
      onSelectChannel(res.channel.id)
      toast.success(`渠道「${res.channel.name}」已创建`)
    } catch (caught) {
      setCreateError(errorMessage(caught))
    } finally {
      setCreating(false)
    }
  }

  async function handleSaveChannel() {
    if (!selectedChannel || !draft || saving) return
    if (!draft.name.trim()) {
      toast.error('请填写渠道名称。')
      return
    }
    setSaving(true)
    try {
      // NEVER send read-only `capabilities` back on save! Only send `capabilityPreferences` when user explicitly modified preferences.
      const res = await api.updateChannel(selectedChannel.id, {
        expectedVersion: selectedChannel.version,
        name: draft.name.trim(),
        description: draft.description.trim(),
        inboundEnabled: draft.inboundEnabled,
        outboundEnabled: draft.outboundEnabled,
        ...(draft.capabilityPreferencesDirty ? { capabilityPreferences: draft.capabilityPreferences } : {}),
        exclusiveInbound: draft.exclusiveInbound,
        config: draft.config,
      })
      onChannelsMutated({ updated: res.channel })
      toast.success('已保存渠道配置')
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  async function handleSendTest(event: FormEvent) {
    event.preventDefault()
    if (!selectedChannel || testing) return
    setTesting(true)
    try {
      const res = await api.testChannel(selectedChannel.id, {
        text: testText.trim() || '测试消息',
        ...(testTo.trim() ? { to: testTo.trim() } : {}),
      })
      setTestModalOpen(false)
      toast.success(res.message || '测试消息已发送')
      void reloadSends(selectedChannel.id)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setTesting(false)
    }
  }

  async function handleDeleteChannel() {
    if (!selectedChannel || deleting) return
    setDeleting(true)
    try {
      await api.deleteChannel(selectedChannel.id)
      onChannelsMutated({ deletedId: selectedChannel.id })
      setDeleteOpen(false)
      onSelectChannel(undefined)
      toast.success(`已删除渠道「${selectedChannel.name}」`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeleting(false)
    }
  }

  async function handleStartFeishuChallenge() {
    if (!selectedChannel || selectedChannel.provider !== 'feishu' || challengeBusy) return
    setChallengeBusy(true)
    setChallengeError(null)
    try {
      const res = await api.createIdentityBindingChallenge({
        provider: 'feishu',
        channelId: selectedChannel.id,
      })
      setChallenge(res.challenge)
      setCopiedCode(false)
      toast.success('已生成一次性绑定验证码，请在有效期内发送给飞书机器人')
    } catch (caught) {
      setChallengeError(errorMessage(caught))
    } finally {
      setChallengeBusy(false)
    }
  }

  async function handleCopyChallengeCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(true)
      toast.success('已复制验证码')
      window.setTimeout(() => setCopiedCode(false), 1800)
    } catch {
      toast.error('无法写入剪贴板')
    }
  }

  async function handleAddBinding(event: FormEvent) {
    event.preventDefault()
    if (!selectedChannel || !isSiteAdmin || bindingBusy) return
    const externalId = newExternalId.trim()
    if (!externalId) {
      toast.error('请填写外部身份 ID（如飞书 ou_xxx 或邮箱）。')
      return
    }
    setBindingBusy(true)
    try {
      const res = await api.createIdentityBinding({
        provider: selectedChannel.provider as IdentityBindingProvider,
        channelId: selectedChannel.id,
        ...(selectedChannel.config.appId ? { appId: selectedChannel.config.appId } : {}),
        externalId,
        ...(newDisplayName.trim() ? { displayName: newDisplayName.trim() } : {}),
      })
      setBindings((prev) => [res.binding, ...prev.filter((b) => b.id !== res.binding.id)])
      setNewExternalId('')
      setNewDisplayName('')
      toast.success('已手工绑定外部身份')
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBindingBusy(false)
    }
  }

  async function handleDeleteBinding(bindingId: string) {
    if (deletingBindingId) return
    setDeletingBindingId(bindingId)
    try {
      await api.deleteIdentityBinding(bindingId)
      setBindings((prev) => prev.filter((b) => b.id !== bindingId))
      toast.success('已解除外部身份绑定')
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeletingBindingId(null)
    }
  }

  async function copyWebhookUrl(channel: MessageChannel) {
    const url = buildChannelHookUrl(api.origin, channel)
    try {
      await navigator.clipboard.writeText(url)
      setCopiedHook(true)
      toast.success('已复制入站 Webhook 地址')
      window.setTimeout(() => setCopiedHook(false), 1800)
    } catch {
      toast.error('无法写入剪贴板')
    }
  }

  function updateConfig(patch: Partial<ChannelConfig>) {
    setDraft((cur) => (cur ? { ...cur, config: { ...cur.config, ...patch } } : cur))
  }

  function updateCapabilityPreference(key: keyof ChannelCapabilityPreferences, value: boolean) {
    setDraft((cur) =>
      cur
        ? {
            ...cur,
            capabilityPreferences: { ...cur.capabilityPreferences, [key]: value },
            capabilityPreferencesDirty: true,
          }
        : cur,
    )
  }

  // Leaf View: Single Channel Details
  if (channelId) {
    return (
      <>
        <header className="module-toolbar messages-toolbar">
          <div className="messages-toolbar-left">
            {onOpenDrawer ? (
              <Button variant="quiet" className="icon-button module-context-toggle" aria-label="打开信息导航" onClick={onOpenDrawer}>
                <Menu size={18} />
              </Button>
            ) : null}
            <Button variant="quiet" size="sm" className="icon-button" aria-label="返回收发渠道总览" onClick={() => onSelectChannel(undefined)}>
              <ArrowLeft size={16} />
            </Button>
            {selectedChannel ? <ProviderIcon provider={selectedChannel.provider} size={17} /> : null}
            <h1>{selectedChannel ? selectedChannel.name : '收发渠道'}</h1>
            {selectedChannel ? (
              <span className={`msg-status-badge msg-status-${selectedChannel.status}`}>
                {channelConnectionStatusLabels[selectedChannel.status]}
              </span>
            ) : null}
          </div>
          <div className="messages-toolbar-actions">
            <Button variant="quiet" size="sm" className="icon-button" aria-label="刷新渠道" title="刷新渠道" disabled={loading} onClick={onRefresh}>
              <RefreshCw size={15} className={loading ? 'is-spinning' : undefined} />
            </Button>
            {selectedChannel?.outboundEnabled ? (
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  setTestTo('')
                  setTestModalOpen(true)
                }}
              >
                <Send size={13} />发送测试消息
              </Button>
            ) : null}
            {selectedChannel ? (
              <>
                <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSaveChannel()}>
                  <Save size={13} />{saving ? '保存中…' : '保存'}
                </Button>
                <Button
                  variant="quiet"
                  size="sm"
                  className="icon-button"
                  aria-label={`删除渠道 ${selectedChannel.name}`}
                  title="删除渠道"
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2 size={14} />
                </Button>
              </>
            ) : null}
          </div>
        </header>

        <div className="messages-scroll">
          <div className="messages-detail-inner">
            {loadError ? (
              <Notice tone="error">
                <span>渠道加载失败：{loadError}</span>
                <Button variant="quiet" size="sm" onClick={onRefresh}>重试</Button>
              </Notice>
            ) : !selectedChannel && !loading ? (
              <Notice tone="warning">
                <span>未找到指定的渠道实例（{channelId}）。</span>
                <Button variant="quiet" size="sm" onClick={() => onSelectChannel(undefined)}>前往新建渠道</Button>
              </Notice>
            ) : null}

            {selectedChannel && draft ? (
              <>
                {/* 1. Basic Config, Read-Only Capabilities Status & User Preferences */}
                <section className="messages-card" aria-label="渠道状态与基础配置">
                  <div className="messages-card-head">
                    <div className="section-title-group">
                      <h2 className="messages-card-title">
                        <ProviderIcon provider={selectedChannel.provider} size={16} />
                        <span>基础配置与能力状态</span>
                      </h2>
                      <span className="muted-tag">{channelProviderLabels[selectedChannel.provider]}</span>
                      <span className="muted-tag">{formatScopeBadge(selectedChannel.scope, selectedChannel.projectId, projectNames)}</span>
                    </div>
                    <div className="messages-event-meta">
                      {selectedChannel.lastReceivedAt ? <span>最近入站：{time(selectedChannel.lastReceivedAt)}</span> : null}
                      {selectedChannel.lastSentAt ? <span>最近外发：{time(selectedChannel.lastSentAt)}</span> : null}
                    </div>
                  </div>

                  {selectedChannel.lastError ? <Notice tone="error">最近错误：{selectedChannel.lastError}</Notice> : null}

                  {/* Read-only live effective capabilities computed by Controller */}
                  {selectedChannel.capabilities ? (
                    <div className="msg-capabilities-bar" aria-label="当前生效能力（只读）">
                      <span className="muted-note">当前生效能力：</span>
                      <span className={`msg-status-badge ${selectedChannel.capabilities.receive ? 'msg-status-connected' : 'msg-status-idle'}`}>
                        入站接收 {selectedChannel.capabilities.receive ? '可用' : '未就绪'}
                      </span>
                      <span className={`msg-status-badge ${selectedChannel.capabilities.send ? 'msg-status-connected' : 'msg-status-idle'}`}>
                        外发推送 {selectedChannel.capabilities.send ? '可用' : '未就绪'}
                      </span>
                      {selectedChannel.provider === 'feishu' ? (
                        <>
                          <span className={`msg-status-badge ${selectedChannel.capabilities.cardCallback ? 'msg-status-connected' : 'msg-status-idle'}`}>
                            卡片回调 {selectedChannel.capabilities.cardCallback ? '可用' : '未就绪'}
                          </span>
                          <span className={`msg-status-badge ${selectedChannel.capabilities.updateCard ? 'msg-status-connected' : 'msg-status-idle'}`}>
                            卡片回写 {selectedChannel.capabilities.updateCard ? '可用' : '未就绪'}
                          </span>
                        </>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="messages-form-grid">
                    <FormField label="渠道名称" htmlFor={`${editFormId}-name`} required>
                      <input
                        id={`${editFormId}-name`}
                        value={draft.name}
                        disabled={saving}
                        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      />
                    </FormField>
                    <FormField label="说明" htmlFor={`${editFormId}-desc`}>
                      <input
                        id={`${editFormId}-desc`}
                        value={draft.description}
                        disabled={saving}
                        onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                      />
                    </FormField>
                  </div>

                  <div className="messages-direction-toggles">
                    <label className="msg-inline-switch">
                      <Switch
                        checked={draft.inboundEnabled}
                        disabled={saving}
                        onCheckedChange={(checked) => setDraft({ ...draft, inboundEnabled: checked })}
                      />
                      <span>接收消息</span>
                    </label>
                    <label className="msg-inline-switch">
                      <Switch
                        checked={draft.outboundEnabled}
                        disabled={saving}
                        onCheckedChange={(checked) => setDraft({ ...draft, outboundEnabled: checked })}
                      />
                      <span>发送消息</span>
                    </label>
                    <label className="msg-inline-switch">
                      <Switch
                        checked={draft.exclusiveInbound}
                        disabled={saving || !draft.inboundEnabled}
                        onCheckedChange={(checked) => setDraft({ ...draft, exclusiveInbound: checked })}
                      />
                      <span>独占入站</span>
                    </label>
                  </div>

                  {selectedChannel.provider === 'feishu' ? (
                    <div className="messages-direction-toggles">
                      <label className="msg-inline-check">
                        <Checkbox
                          checked={draft.capabilityPreferences.cardCallback ?? true}
                          disabled={saving}
                          onCheckedChange={(checked) => updateCapabilityPreference('cardCallback', checked === true)}
                        />
                        <span>允许卡片交互回调</span>
                      </label>
                      <label className="msg-inline-check">
                        <Checkbox
                          checked={draft.capabilityPreferences.updateCard ?? true}
                          disabled={saving}
                          onCheckedChange={(checked) => updateCapabilityPreference('updateCard', checked === true)}
                        />
                        <span>允许多端卡片回写</span>
                      </label>
                    </div>
                  ) : null}
                </section>

                {/* 2. Provider-specific Config */}
                <section className="messages-card" aria-label="协议与连接配置">
                  <div className="messages-card-head">
                    <div className="section-title-group">
                      <h3 className="messages-card-title">
                        <Terminal size={14} aria-hidden="true" />
                        <span>{channelProviderLabels[selectedChannel.provider]} 参数</span>
                      </h3>
                      <FieldHelpTooltip content="密钥与密码类字段在服务端加密保存，留空保存将保留原密钥不变。" />
                    </div>
                  </div>

                  {selectedChannel.provider === 'webhook' ? (
                    <>
                      {draft.inboundEnabled ? (
                        <FormField label="入站 Webhook URL" htmlFor={`${editFormId}-hook-url`}>
                          <div className="token-field">
                            <input
                              id={`${editFormId}-hook-url`}
                              readOnly
                              className="mono"
                              aria-label="入站 Webhook URL"
                              value={buildChannelHookUrl(api.origin, selectedChannel)}
                            />
                            <Button onClick={() => void copyWebhookUrl(selectedChannel)}>
                              {copiedHook ? <Check size={14} /> : <Copy size={14} />}
                              {copiedHook ? '已复制' : '复制地址'}
                            </Button>
                          </div>
                        </FormField>
                      ) : null}
                      <div className="messages-form-grid">
                        <FormField label="签名校验 Secret" htmlFor={`${editFormId}-hook-secret`}>
                          <input
                            id={`${editFormId}-hook-secret`}
                            type="password"
                            placeholder={selectedChannel.config.hasSecret ? '已加密保存（留空不变）' : '可选 HMAC 密钥'}
                            value={draft.config.secret ?? ''}
                            disabled={saving}
                            onChange={(event) => updateConfig({ secret: event.target.value })}
                          />
                        </FormField>
                        {draft.outboundEnabled ? (
                          <FormField label="出站目标 Webhook URL" htmlFor={`${editFormId}-out-url`}>
                            <input
                              id={`${editFormId}-out-url`}
                              type="url"
                              placeholder="https://hooks.example.com/notify"
                              value={draft.config.webhookUrl ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ webhookUrl: event.target.value })}
                            />
                          </FormField>
                        ) : null}
                      </div>
                    </>
                  ) : null}

                  {selectedChannel.provider === 'feishu' || selectedChannel.provider === 'dingtalk' ? (
                    <>
                      <SwitchControl
                        checked={Boolean(draft.config.streamMode)}
                        disabled={saving}
                        onChange={(event) => updateConfig({ streamMode: event.target.checked })}
                      >
                        长连接 / Stream 模式（免公网域名）
                      </SwitchControl>
                      <div className="messages-form-grid">
                        <FormField label="App ID" htmlFor={`${editFormId}-appid`}>
                          <input
                            id={`${editFormId}-appid`}
                            placeholder="应用 App ID"
                            value={draft.config.appId ?? ''}
                            disabled={saving}
                            onChange={(event) => updateConfig({ appId: event.target.value })}
                          />
                        </FormField>
                        <FormField label="App Secret" htmlFor={`${editFormId}-appsecret`}>
                          <input
                            id={`${editFormId}-appsecret`}
                            type="password"
                            placeholder={selectedChannel.config.hasAppSecret ? '已加密保存（留空不变）' : '应用 App Secret'}
                            value={draft.config.appSecret ?? ''}
                            disabled={saving}
                            onChange={(event) => updateConfig({ appSecret: event.target.value })}
                          />
                        </FormField>
                        <FormField label="默认接收目标 (可选)" htmlFor={`${editFormId}-default-to`} hint="应用机器人发送时使用。群机器人 Webhook 发送到固定群聊。">
                          <input
                            id={`${editFormId}-default-to`}
                            type="text"
                            placeholder={selectedChannel.provider === 'feishu' ? 'oc_群聊ID / ou_用户OpenID / 邮箱' : 'cid... 群会话ID'}
                            value={draft.config.defaultTo ?? ''}
                            disabled={saving}
                            onChange={(event) => updateConfig({ defaultTo: event.target.value })}
                          />
                        </FormField>
                        <FormField label="群机器人 Webhook URL" htmlFor={`${editFormId}-boturl`}>
                          <input
                            id={`${editFormId}-boturl`}
                            type="url"
                            placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                            value={draft.config.botWebhookUrl ?? ''}
                            disabled={saving}
                            onChange={(event) => updateConfig({ botWebhookUrl: event.target.value })}
                          />
                        </FormField>
                        <FormField label="群机器人签名密钥" htmlFor={`${editFormId}-botsecret`}>
                          <input
                            id={`${editFormId}-botsecret`}
                            type="password"
                            placeholder={selectedChannel.config.hasBotSecret ? '已加密保存（留空不变）' : '可选加签密钥'}
                            value={draft.config.botSecret ?? ''}
                            disabled={saving}
                            onChange={(event) => updateConfig({ botSecret: event.target.value })}
                          />
                        </FormField>
                      </div>
                    </>
                  ) : null}

                  {selectedChannel.provider === 'email' ? (
                    <>
                      {draft.inboundEnabled ? (
                        <div className="messages-form-grid">
                          <FormField label="IMAP 服务器" htmlFor={`${editFormId}-imap-host`}>
                            <input
                              id={`${editFormId}-imap-host`}
                              placeholder="imap.example.com"
                              value={draft.config.imapHost ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ imapHost: event.target.value })}
                            />
                          </FormField>
                          <FormField label="IMAP 端口" htmlFor={`${editFormId}-imap-port`}>
                            <input
                              id={`${editFormId}-imap-port`}
                              type="number"
                              value={draft.config.imapPort ?? 993}
                              disabled={saving}
                              onChange={(event) => updateConfig({ imapPort: Number(event.target.value) || 993 })}
                            />
                          </FormField>
                          <FormField label="IMAP 用户名" htmlFor={`${editFormId}-imap-user`}>
                            <input
                              id={`${editFormId}-imap-user`}
                              value={draft.config.imapUser ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ imapUser: event.target.value })}
                            />
                          </FormField>
                          <FormField label="IMAP 密码 / 授权码" htmlFor={`${editFormId}-imap-pass`}>
                            <input
                              id={`${editFormId}-imap-pass`}
                              type="password"
                              placeholder={selectedChannel.config.hasImapPassword ? '已加密保存（留空不变）' : 'IMAP 密码或授权码'}
                              value={draft.config.imapPassword ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ imapPassword: event.target.value })}
                            />
                          </FormField>
                          <CheckboxControl
                            checked={draft.config.imapTls ?? true}
                            disabled={saving}
                            onChange={(event) => updateConfig({ imapTls: event.target.checked })}
                          >
                            IMAP 启用 TLS
                          </CheckboxControl>
                        </div>
                      ) : null}

                      {draft.outboundEnabled ? (
                        <div className="messages-form-grid">
                          <FormField label="SMTP 服务器" htmlFor={`${editFormId}-smtp-host`}>
                            <input
                              id={`${editFormId}-smtp-host`}
                              placeholder="smtp.example.com"
                              value={draft.config.smtpHost ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ smtpHost: event.target.value })}
                            />
                          </FormField>
                          <FormField label="SMTP 端口" htmlFor={`${editFormId}-smtp-port`}>
                            <input
                              id={`${editFormId}-smtp-port`}
                              type="number"
                              value={draft.config.smtpPort ?? 465}
                              disabled={saving}
                              onChange={(event) => updateConfig({ smtpPort: Number(event.target.value) || 465 })}
                            />
                          </FormField>
                          <FormField label="SMTP 用户名" htmlFor={`${editFormId}-smtp-user`}>
                            <input
                              id={`${editFormId}-smtp-user`}
                              value={draft.config.smtpUser ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ smtpUser: event.target.value })}
                            />
                          </FormField>
                          <FormField label="SMTP 密码 / 授权码" htmlFor={`${editFormId}-smtp-pass`}>
                            <input
                              id={`${editFormId}-smtp-pass`}
                              type="password"
                              placeholder={selectedChannel.config.hasSmtpPassword ? '已加密保存（留空不变）' : 'SMTP 密码或授权码'}
                              value={draft.config.smtpPassword ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ smtpPassword: event.target.value })}
                            />
                          </FormField>
                          <FormField label="发件人邮箱 (From)" htmlFor={`${editFormId}-smtp-from`}>
                            <input
                              id={`${editFormId}-smtp-from`}
                              type="email"
                              placeholder="bot@example.com"
                              value={draft.config.smtpFrom ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ smtpFrom: event.target.value })}
                            />
                          </FormField>
                          <FormField label="默认收件人 (To)" htmlFor={`${editFormId}-smtp-to`}>
                            <input
                              id={`${editFormId}-smtp-to`}
                              type="email"
                              placeholder="team@example.com"
                              value={draft.config.defaultTo ?? ''}
                              disabled={saving}
                              onChange={(event) => updateConfig({ defaultTo: event.target.value })}
                            />
                          </FormField>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </section>

                {/* 3. Channel Send History (GET /api/v1/channels/{id}/sends) */}
                <section className="messages-card" aria-label="渠道发送历史">
                  <div className="messages-card-head">
                    <h3 className="messages-card-title">
                      <History size={14} aria-hidden="true" />
                      <span>发送历史（{sends.length}）</span>
                    </h3>
                    <Button variant="quiet" size="sm" disabled={sendsLoading} onClick={() => void reloadSends(selectedChannel.id)}>
                      <RefreshCw size={13} className={sendsLoading ? 'is-spinning' : undefined} />刷新
                    </Button>
                  </div>

                  {sendsError ? (
                    <Notice tone="error">
                      <span>发送历史加载失败：{sendsError}</span>
                      <Button variant="quiet" size="sm" onClick={() => void reloadSends(selectedChannel.id)}>重试</Button>
                    </Notice>
                  ) : sendsLoading && sends.length === 0 ? (
                    <p className="muted-note" role="status">正在加载发送历史…</p>
                  ) : sends.length === 0 ? (
                    <p className="muted-note">暂无外发消息或卡片回写记录。</p>
                  ) : (
                    <div className="flat-list">
                      {sends.map((rec) => (
                        <div className="flat-row" key={rec.id}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              {rec.status === 'succeeded' ? <CheckCircle2 size={13} aria-hidden="true" /> : <XCircle size={13} aria-hidden="true" />}
                              <span className="role-pill">{sendOpLabels[rec.op]}</span>
                              <span className={`msg-status-badge msg-status-${rec.status}`}>
                                {rec.status === 'succeeded' ? '成功' : '失败'}
                              </span>
                              <span className="muted-tag">v{rec.contentVersion}</span>
                              {rec.providerMessageId ? <span className="muted-tag mono">{rec.providerMessageId}</span> : null}
                              {rec.recipientRef ? <span className="muted-tag">目标：{rec.recipientRef}</span> : null}
                            </div>
                            {rec.lastError ? <span className="flat-row-sub msg-trace-error">{rec.lastError}</span> : null}
                          </div>
                          {rec.createdAt ? <span className="muted-note">{time(rec.createdAt)}</span> : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 4. Bound Routes Reverse View */}
                <section className="messages-card" aria-label="绑定了该渠道的路由">
                  <div className="messages-card-head">
                    <h3 className="messages-card-title">
                      <GitBranch size={14} aria-hidden="true" />
                      <span>已绑定路由（{boundRoutes.length + boundLegacyEdges.length}）</span>
                    </h3>
                  </div>
                  {boundRoutes.length === 0 && boundLegacyEdges.length === 0 ? (
                    <p className="muted-note">当前尚无路由引用该渠道。可在左侧「路由」中将本渠道添加为目标或消息源。</p>
                  ) : (
                    <div className="flat-list">
                      {boundRoutes.map((route) => (
                        <div className="flat-row" key={route.id}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <StatusDot tone={route.enabled ? 'online' : 'idle'} label={route.enabled ? '已启用' : '已停用'} />
                              <strong>{route.name}</strong>
                              <DeliveryClassBadge deliveryClass={route.deliveryClass} />
                              <span className="muted-tag">{route.sources.length} 源 → {route.targets.length} 目标</span>
                            </div>
                          </div>
                          <div className="flat-row-actions">
                            <Button variant="quiet" size="sm" onClick={() => onSelectRoute(route.id)}>
                              查看路由
                            </Button>
                          </div>
                        </div>
                      ))}
                      {boundLegacyEdges.map((edge) => (
                        <div className="flat-row" key={edge.subscriptionId}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <Link2 size={13} aria-hidden="true" />
                              <strong>{edge.sourceName} → {edge.targetName}</strong>
                              <span className="muted-tag">旧直连订阅</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 5. External Identity Bindings (Feishu 1-time challenge for users; manual form for Site Admins only) */}
                {showIdentitySection ? (
                  <section className="messages-card" aria-label="外部身份绑定管理">
                    <div className="messages-card-head">
                      <div className="section-title-group">
                        <h3 className="messages-card-title">
                          <ShieldCheck size={14} aria-hidden="true" />
                          <span>外部身份绑定（{channelBindings.length}）</span>
                        </h3>
                        <FieldHelpTooltip content="仅当外部身份通过验证绑定到平台账户后，来自飞书卡片的审批操作与会话回复才以你的可信用户身份执行。" />
                      </div>
                      <Button variant="quiet" size="sm" disabled={bindingsLoading} onClick={() => void reloadBindings()}>
                        <RefreshCw size={13} />刷新
                      </Button>
                    </div>

                    {bindingsError ? (
                      <Notice tone="error">
                        <span>身份绑定加载失败：{bindingsError}</span>
                        <Button variant="quiet" size="sm" onClick={() => void reloadBindings()}>重试</Button>
                      </Notice>
                    ) : null}

                    {/* Feishu One-Time Code Challenge Flow (for all users) */}
                    {selectedChannel.provider === 'feishu' ? (
                      <div className="msg-challenge-box">
                        <div className="messages-card-head">
                          <div className="section-title-group">
                            <KeyRound size={14} aria-hidden="true" />
                            <strong>飞书验证码自助绑定</strong>
                          </div>
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={challengeBusy}
                            onClick={() => void handleStartFeishuChallenge()}
                          >
                            <KeyRound size={13} />
                            {challengeBusy ? '生成中…' : challenge ? '重新获取验证码' : '获取验证码'}
                          </Button>
                        </div>

                        {challengeError ? <Notice tone="error">{challengeError}</Notice> : null}

                        {challenge ? (
                          <div className="msg-challenge-code-panel" role="status">
                            <div className="msg-challenge-code-row">
                              <code className="msg-challenge-code">{challenge.code}</code>
                              <Button variant="quiet" size="sm" onClick={() => void handleCopyChallengeCode(challenge.code)}>
                                {copiedCode ? <Check size={13} /> : <Copy size={13} />}
                                {copiedCode ? '已复制' : '复制验证码'}
                              </Button>
                            </div>
                            <p className="muted-note">
                              请将验证码 <strong className="mono">{challenge.code}</strong> 发送给该飞书机器人完成归属验证
                              {challenge.expiresAt ? (
                                <>
                                  （<Clock size={11} aria-hidden="true" style={{ verticalAlign: -1 }} /> 有效期至 {time(challenge.expiresAt)}）
                                </>
                              ) : null}
                              ，发送完成后点击右上角「刷新」确认生效。
                            </p>
                          </div>
                        ) : (
                          <p className="muted-note">点击「获取验证码」生成 10 分钟一次性验证码（如 AIB-XXXXXX），发送给飞书机器人即可安全完成账号绑定。</p>
                        )}
                      </div>
                    ) : null}

                    {/* Manual Binding Form (Site Admins ONLY) */}
                    {isSiteAdmin ? (
                      <form className="msg-binding-form" aria-label="管理员手工绑定" onSubmit={(event) => void handleAddBinding(event)}>
                        <input
                          id={`${bindFormId}-ext`}
                          aria-label="外部身份 ID"
                          className="mono"
                          placeholder={
                            selectedChannel.provider === 'feishu'
                              ? '管理员手工绑定：飞书 open_id（ou_xxx）'
                              : selectedChannel.provider === 'email'
                                ? '管理员手工绑定：发件人邮箱'
                                : '管理员手工绑定：钉钉用户 ID'
                          }
                          value={newExternalId}
                          disabled={bindingBusy}
                          onChange={(event) => setNewExternalId(event.target.value)}
                        />
                        <input
                          id={`${bindFormId}-name`}
                          aria-label="绑定备注名称"
                          placeholder="显示名称（如：我的飞书）"
                          value={newDisplayName}
                          disabled={bindingBusy}
                          onChange={(event) => setNewDisplayName(event.target.value)}
                        />
                        <Button type="submit" variant="default" size="sm" disabled={bindingBusy || !newExternalId.trim()}>
                          <Plus size={13} />{bindingBusy ? '绑定中…' : '手工绑定'}
                        </Button>
                      </form>
                    ) : null}

                    {channelBindings.length > 0 ? (
                      <div className="flat-list">
                        {channelBindings.map((b) => (
                          <div className="flat-row" key={b.id}>
                            <div className="flat-row-main">
                              <div className="flat-row-title">
                                <strong>{b.displayName || b.externalId}</strong>
                                <span className="muted-tag mono">{b.externalId}</span>
                                <span className="role-pill">{b.verifiedVia}</span>
                                {b.appId ? <span className="muted-tag mono">{b.appId}</span> : null}
                              </div>
                            </div>
                            <div className="flat-row-actions">
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={`解绑 ${b.displayName || b.externalId}`}
                                disabled={deletingBindingId === b.id}
                                onClick={() => void handleDeleteBinding(b.id)}
                              >
                                <Trash2 size={13} />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : !bindingsLoading ? (
                      <p className="muted-note">尚未绑定外部身份。</p>
                    ) : null}
                  </section>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        {/* Send Test Message Modal */}
        {testModalOpen && selectedChannel ? (
          <Modal title={`发送测试消息 · ${selectedChannel.name}`} close={() => setTestModalOpen(false)} preventClose={testing}>
            <form className="dialog-body" onSubmit={(event) => void handleSendTest(event)}>
              <FormField label="测试消息内容" htmlFor={`${editFormId}-test-text`} required>
                <textarea
                  id={`${editFormId}-test-text`}
                  className="table-drawer-textarea"
                  rows={3}
                  value={testText}
                  disabled={testing}
                  onChange={(event) => setTestText(event.target.value)}
                />
              </FormField>
              {selectedChannel.provider === 'email' ? (
                <FormField label="收件人邮箱（可选，默认使用渠道收件人）" htmlFor={`${editFormId}-test-to`}>
                  <input
                    id={`${editFormId}-test-to`}
                    type="email"
                    placeholder={selectedChannel.config.defaultTo || 'recipient@example.com'}
                    value={testTo}
                    disabled={testing}
                    onChange={(event) => setTestTo(event.target.value)}
                  />
                </FormField>
              ) : null}
              {selectedChannel.provider === 'feishu' || selectedChannel.provider === 'dingtalk' ? (
                <FormField label="接收目标（可选，默认使用渠道默认目标）" htmlFor={`${editFormId}-test-to`}>
                  <input
                    id={`${editFormId}-test-to`}
                    type="text"
                    placeholder={
                      selectedChannel.config.defaultTo ||
                      (selectedChannel.provider === 'feishu'
                        ? 'oc_群聊ID / ou_用户OpenID / om_消息ID / 邮箱'
                        : 'cid... 群会话ID')
                    }
                    value={testTo}
                    disabled={testing}
                    onChange={(event) => setTestTo(event.target.value)}
                  />
                </FormField>
              ) : null}
              <div className="dialog-actions">
                <Button variant="quiet" disabled={testing} onClick={() => setTestModalOpen(false)}>取消</Button>
                <Button type="submit" variant="primary" disabled={testing}>
                  <Send size={13} />{testing ? '发送中…' : '发送测试消息'}
                </Button>
              </div>
            </form>
          </Modal>
        ) : null}

        <ConfirmDialog
          open={deleteOpen && Boolean(selectedChannel)}
          title={selectedChannel ? `删除渠道「${selectedChannel.name}」？` : '删除渠道？'}
          description="删除后相关连接配置无法恢复。"
          confirmLabel="确认删除"
          busyLabel="删除中…"
          variant="danger"
          busy={deleting}
          onCancel={() => { if (!deleting) setDeleteOpen(false) }}
          onConfirm={() => void handleDeleteChannel()}
        />
      </>
    )
  }

  // Parent View: Configured Channels First + Create New Channel
  return (
    <>
      <header className="messages-toolbar">
        <div className="messages-toolbar-left">
          {onOpenDrawer ? (
            <UIButton
              variant="ghost"
              size="icon-sm"
              className="module-context-toggle"
              aria-label="打开信息导航"
              onClick={onOpenDrawer}
            >
              <Menu size={16} />
            </UIButton>
          ) : null}
          <h1>收发渠道</h1>
        </div>
        <div className="messages-toolbar-actions">
          <UIButton
            variant="ghost"
            size="icon-sm"
            aria-label="刷新渠道"
            title="刷新渠道"
            disabled={loading}
            onClick={onRefresh}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
          </UIButton>
        </div>
      </header>

      <div className="messages-scroll">
        <div className="messages-detail-inner">

        {loadError ? (
          <Notice tone="error">
            <span>收发渠道加载失败：{loadError}</span>
            <UIButton variant="ghost" size="sm" onClick={onRefresh}>重试</UIButton>
          </Notice>
        ) : null}

        {channels.length > 0 ? (
          <section className="messages-section" aria-label="已建渠道状态总览">
            <div className="messages-section-head">
              <h2>已配置渠道</h2>
            </div>
            <div className="messages-panel">
              <div className="messages-divided-list">
                {channels.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    className="messages-list-row is-clickable"
                    onClick={() => onSelectChannel(ch.id)}
                  >
                    <div className="flat-row-main">
                      <div className="flat-row-title">
                        <ProviderIcon provider={ch.provider} size={15} />
                        <strong>{ch.name}</strong>
                        <Badge variant={channelVisualTone(ch) === 'online' ? 'success' : channelVisualTone(ch) === 'error' ? 'destructive' : 'secondary'}>
                          {channelStatusDotTitle(ch)}
                        </Badge>
                      </div>
                      <span className="flat-row-sub">
                        {channelProviderLabels[ch.provider]} · {formatScopeBadge(ch.scope, ch.projectId, projectNames)}
                        {ch.lastError ? ` · ${ch.lastError}` : ''}
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground">配置</span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        ) : null}

        <form className="messages-section" aria-label="新建收发渠道" onSubmit={(event) => void handleCreateChannel(event)}>
          <div className="messages-section-head">
            <h2>新建收发渠道</h2>
          </div>

          <div className="messages-card">

          {createError ? <Notice tone="error">{createError}</Notice> : null}

          <FormField label="渠道类型" required>
            <div className="channel-provider-grid" role="group" aria-label="选择渠道类型">
              {channelProviders.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`channel-provider-card${createProvider === item ? ' is-selected' : ''}`}
                  aria-pressed={createProvider === item}
                  disabled={creating}
                  onClick={() => setCreateProvider(item)}
                >
                  <div className="channel-provider-card-head">
                    <ProviderIcon provider={item} size={15} />
                    <span>{channelProviderLabels[item]}</span>
                  </div>
                  <p>{channelProviderDescriptions[item]}</p>
                </button>
              ))}
            </div>
          </FormField>

          <div className="messages-form-grid">
            <FormField label="归属空间" required>
              <SelectControl
                label="归属空间"
                value={createScopeKey}
                options={scopeOptions}
                disabled={creating}
                onChange={setCreateScopeKey}
              />
            </FormField>
            <FormField label="渠道名称" htmlFor={`${createFormId}-name`} required>
              <Input
                id={`${createFormId}-name`}
                required
                maxLength={120}
                placeholder={`例如：研发告警 ${channelProviderLabels[createProvider]}`}
                value={createName}
                disabled={creating}
                onChange={(event) => {
                  setCreateName(event.target.value)
                  setCreateError(null)
                }}
              />
            </FormField>
          </div>

          <FormField label="用途说明" htmlFor={`${createFormId}-desc`}>
            <Input
              id={`${createFormId}-desc`}
              maxLength={240}
              placeholder="写一句渠道用途（选填）"
              value={createDesc}
              disabled={creating}
              onChange={(event) => setCreateDesc(event.target.value)}
            />
          </FormField>

          <div className="messages-direction-toggles">
            <label className="msg-inline-switch">
              <Switch checked={createInbound} disabled={creating} onCheckedChange={setCreateInbound} />
              <span>接收消息</span>
            </label>
            <label className="msg-inline-switch">
              <Switch checked={createOutbound} disabled={creating} onCheckedChange={setCreateOutbound} />
              <span>发送消息</span>
            </label>
            {createProvider === 'feishu' || createProvider === 'dingtalk' ? (
              <label className="msg-inline-switch">
                <Switch checked={createStreamMode} disabled={creating} onCheckedChange={setCreateStreamMode} />
                <span>长连接接收</span>
              </label>
            ) : null}
            <label className="msg-inline-switch">
              <Switch checked={createExclusiveInbound} disabled={creating || !createInbound} onCheckedChange={setCreateExclusiveInbound} />
              <span>独占入站</span>
            </label>
          </div>

          {createProvider === 'feishu' ? (
            <div className="messages-direction-toggles">
              <label className="msg-inline-check">
                <Checkbox
                  checked={createCardCallbackPref ?? true}
                  disabled={creating}
                  onCheckedChange={(checked) => setCreateCardCallbackPref(checked === true)}
                />
                <span>允许卡片交互回调</span>
              </label>
              <label className="msg-inline-check">
                <Checkbox
                  checked={createUpdateCardPref ?? true}
                  disabled={creating}
                  onCheckedChange={(checked) => setCreateUpdateCardPref(checked === true)}
                />
                <span>允许多端卡片回写</span>
              </label>
            </div>
          ) : null}

          <div className="messages-card-actions-end">
            <UIButton type="submit" variant="default" size="sm" disabled={creating || !createName.trim()}>
              <Plus size={13} />{creating ? '创建中…' : '创建渠道'}
            </UIButton>
          </div>
          </div>
        </form>
        </div>
      </div>
    </>
  )
}
