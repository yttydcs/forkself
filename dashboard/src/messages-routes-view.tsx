import { useEffect, useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowLeft,
  Menu,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { FormField } from './form-controls'
import { Badge, Input, Switch, Tabs, TabsList, TabsTrigger, UIButton } from '@/components/ui'
import type {
  EventFilterConfig,
  EventSeverity,
  EventSource,
  EventTableColumnMapping,
  EventTableWriteMode,
  MessageChannel,
  MessageRoute,
  MessageRouteInput,
  MessageScope,
  RouteDeliveryClass,
  RouteEmitterMode,
  RouteSourceKind,
  RouteTargetKind,
} from './message-contract'
import {
  channelProviderLabels,
  eventSeverities,
  eventSeverityLabels,
  routeDeliveryClasses,
  routeDeliveryClassLabels,
  routeEmitterModeLabels,
  routeEmitterModes,
  routeSourceKindLabels,
  routeTargetKindLabels,
  routeTargetKinds,
} from './message-contract'
import type { DeviceProfile } from './device-resource-contract'
import { MessagesFlowGraph } from './messages-flow-graph'
import { DeliveryClassBadge, SourceKindIcon, StatusDot, TargetIcon, formatScopeBadge } from './messages-icons'
import {
  normalizeProtocolTargetConfig,
  ProtocolRouteTargetEditor,
} from './domains/automation/ProtocolRouteTargetEditor'
import type { ProtocolTargetConfig } from './domains/automation/ProtocolRouteTargetEditor'
import type { AutomationInventoryItem, KernelScope } from './kernel-contract'
import type { ScriptSummary } from './script-contract'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import type { TableSummary } from './table-contract'
import { useToast } from './toast'
import type { Machine, Project, ResidentAgent, Session } from './types'
import { residentAgentRoleKindLabels } from './types'
import { ConfirmDialog, Notice } from './ui'
import { errorMessage } from './use-platform'

type SourceDraft = {
  key: string
  sourceKind: RouteSourceKind
  sourceRef: string
  emitterMode: RouteEmitterMode
  eventTypesText: string
  severities: EventSeverity[]
  routeKey: string
  keyword: string
  /** Preserved advanced filter fields not edited inline */
  preservedFieldPath?: string
  preservedEqualsValue?: string
  preservedEquals?: unknown
}

type TargetDraft = {
  key: string
  /** Existing target ID preserved across updates ONLY when targetKind & targetId remain unchanged */
  existingId?: string
  originalTargetKind?: RouteTargetKind
  originalTargetId?: string
  targetKind: RouteTargetKind
  targetId: string
  enabled: boolean
  messageTemplate: string
  to: string
  tableMode: EventTableWriteMode
  upsertKeyColumn: string
  protocolConfig?: ProtocolTargetConfig
  /** Preserved advanced table/target config fields not edited inline */
  preservedColumnMappings?: EventTableColumnMapping[]
  preservedTargetConfig?: Record<string, unknown>
  preservedRawPayloadColId?: string
}

type RouteDraft = {
  scopeKey: string
  name: string
  description: string
  deliveryClass: RouteDeliveryClass
  enabled: boolean
  delayExternalSeconds: number
  cooldownSeconds: number
  sources: SourceDraft[]
  targets: TargetDraft[]
}

const COOLDOWN_PRESETS: readonly { label: string; seconds: number }[] = [
  { label: '不限', seconds: 0 },
  { label: '5 分钟', seconds: 300 },
  { label: '10 分钟', seconds: 600 },
]

function parseScopeKey(scopeKey: string): { scope: MessageScope; projectId?: string } {
  if (scopeKey === 'system') return { scope: 'system' }
  if (scopeKey.startsWith('project:')) return { scope: 'project', projectId: scopeKey.slice('project:'.length) }
  return { scope: 'personal' }
}

function allowedSourceKindsForScope(scope: MessageScope): readonly RouteSourceKind[] {
  switch (scope) {
    case 'system':
      return ['system_health', 'machine', 'resident_agent', 'event_source', 'session', 'script', 'table']
    case 'project':
      return ['project_health', 'resident_agent', 'event_source', 'project_sessions', 'session', 'table', 'script']
    case 'personal':
      return ['machine', 'device', 'resident_agent', 'event_source', 'session', 'table', 'script']
  }
}

function defaultEmitterModeFor(kind: RouteSourceKind): RouteEmitterMode {
  switch (kind) {
    case 'session':
    case 'project_sessions':
    case 'system_health':
    case 'project_health':
    case 'machine':
    case 'device':
    case 'script':
      return 'lifecycle'
    case 'table':
      return 'change'
    default:
      return 'stream'
  }
}

function defaultSourceRefFor(kind: RouteSourceKind, projectId?: string): string {
  switch (kind) {
    case 'system_health':
      return 'platform'
    case 'project_health':
      return projectId ?? ''
    case 'machine':
    case 'device':
      return 'all'
    default:
      return ''
  }
}

function emptyRouteDraft(currentUserId: string): RouteDraft {
  return {
    scopeKey: 'personal',
    name: '',
    description: '',
    deliveryClass: 'notification',
    enabled: true,
    delayExternalSeconds: 0,
    cooldownSeconds: 0,
    sources: [
      {
        key: 'src-init-1',
        sourceKind: 'event_source',
        sourceRef: '',
        emitterMode: 'stream',
        eventTypesText: '',
        severities: [],
        routeKey: '',
        keyword: '',
      },
    ],
    targets: [
      {
        key: 'tgt-init-1',
        targetKind: 'in_app',
        targetId: currentUserId || 'self',
        enabled: true,
        messageTemplate: '',
        to: '',
        tableMode: 'append',
        upsertKeyColumn: '',
      },
    ],
  }
}

function draftFromRoute(route: MessageRoute): RouteDraft {
  return {
    scopeKey:
      route.scope === 'system'
        ? 'system'
        : route.scope === 'project' && route.projectId
          ? `project:${route.projectId}`
          : 'personal',
    name: route.name,
    description: route.description,
    deliveryClass: route.deliveryClass,
    enabled: route.enabled,
    delayExternalSeconds: Math.min(600, Math.max(0, route.policy.delayExternalSeconds ?? 0)),
    cooldownSeconds: Math.min(86400, Math.max(0, route.policy.cooldownSeconds ?? 0)),
    sources: route.sources.map((s, idx) => {
      const isRouteKeyFilter = s.sourceKind === 'resident_agent' && s.filter?.fieldPath === 'routeKey'
      return {
        key: s.id || `src-${idx}`,
        sourceKind: s.sourceKind,
        sourceRef: s.sourceRef,
        emitterMode: s.emitterMode,
        eventTypesText: s.eventTypes.join(', '),
        severities: s.severities ? [...s.severities] : [],
        routeKey: isRouteKeyFilter ? (s.filter?.equalsValue ?? '') : '',
        keyword: s.filter?.keyword ?? '',
        preservedFieldPath: isRouteKeyFilter ? undefined : s.filter?.fieldPath,
        preservedEqualsValue: isRouteKeyFilter ? undefined : s.filter?.equalsValue,
        preservedEquals: s.filter?.equals,
      }
    }),
    targets: route.targets.map((t, idx) => {
      const rawPayloadColId =
        typeof t.targetConfig?.rawPayloadColId === 'string' && t.targetConfig.rawPayloadColId.trim()
          ? t.targetConfig.rawPayloadColId.trim()
          : t.rawPayloadColId
      return {
        key: t.id || `tgt-${idx}`,
        existingId: t.id || undefined,
        originalTargetKind: t.targetKind,
        originalTargetId: t.targetId,
        targetKind: t.targetKind,
        targetId: t.targetId,
        enabled: t.enabled,
        messageTemplate: t.messageTemplate ?? '',
        to: t.to ?? '',
        tableMode: t.tableMode ?? 'append',
        upsertKeyColumn: t.upsertKeyColumn ?? '',
        ...(t.targetKind === 'protocol' ? { protocolConfig: normalizeProtocolTargetConfig(t.targetConfig) } : {}),
        preservedColumnMappings: t.columnMappings,
        preservedTargetConfig: t.targetConfig ? { ...t.targetConfig } : undefined,
        preservedRawPayloadColId: rawPayloadColId,
      }
    }),
  }
}

function buildSourceFilter(s: SourceDraft): EventFilterConfig | undefined {
  const trimmedRouteKey = s.sourceKind === 'resident_agent' ? s.routeKey.trim() : ''
  const filter: EventFilterConfig = {
    ...(s.keyword.trim() ? { keyword: s.keyword.trim() } : {}),
    ...(s.preservedEquals !== undefined ? { equals: s.preservedEquals } : {}),
    ...(trimmedRouteKey
      ? { fieldPath: 'routeKey', equalsValue: trimmedRouteKey }
      : {
          ...(s.preservedFieldPath ? { fieldPath: s.preservedFieldPath } : {}),
          ...(s.preservedEqualsValue ? { equalsValue: s.preservedEqualsValue } : {}),
        }),
  }
  return Object.keys(filter).length > 0 ? filter : undefined
}

function toRouteInput(draft: RouteDraft, expectedVersion?: number): MessageRouteInput {
  const { scope, projectId } = parseScopeKey(draft.scopeKey)
  const delaySec = Math.min(600, Math.max(0, Math.trunc(Number(draft.delayExternalSeconds) || 0)))
  const cooldownSec = Math.min(86400, Math.max(0, Math.trunc(Number(draft.cooldownSeconds) || 0)))
  return {
    scope,
    ...(projectId ? { projectId } : {}),
    name: draft.name.trim(),
    ...(draft.description.trim() ? { description: draft.description.trim() } : { description: '' }),
    deliveryClass: draft.deliveryClass,
    enabled: draft.enabled,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    policy: {
      consumeMode: 'any',
      delayExternalSeconds: delaySec,
      cooldownSeconds: cooldownSec,
      onTimeout: 'keep_waiting',
    },
    sources: draft.sources
      .map((s) => {
        const effectiveRef =
          s.sourceRef.trim() ||
          (s.sourceKind === 'system_health'
            ? 'platform'
            : s.sourceKind === 'project_health' && projectId
              ? projectId
              : '')
        return { s, effectiveRef }
      })
      .filter(({ effectiveRef }) => Boolean(effectiveRef))
      .map(({ s, effectiveRef }) => {
        const eventTypes = s.eventTypesText
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean)
        const filter = buildSourceFilter(s)
        return {
          sourceKind: s.sourceKind,
          sourceRef: effectiveRef,
          emitterMode: s.emitterMode,
          ...(eventTypes.length > 0 ? { eventTypes } : {}),
          ...(s.severities.length > 0 ? { severities: s.severities } : {}),
          ...(filter ? { filter } : {}),
        }
      }),
    targets: draft.targets
      .filter((t) => t.targetId.trim())
      .map((t) => {
        const trimmedTargetId = t.targetId.trim()
        const canReuseId = Boolean(
          t.existingId &&
            t.targetKind === t.originalTargetKind &&
            trimmedTargetId === t.originalTargetId,
        )
        const targetConfig: Record<string, unknown> =
          t.targetKind === 'protocol'
            ? (t.protocolConfig ?? normalizeProtocolTargetConfig(t.preservedTargetConfig))
            : {
                ...(t.preservedTargetConfig ?? {}),
                ...(t.targetKind === 'table' && t.preservedRawPayloadColId
                  ? { rawPayloadColId: t.preservedRawPayloadColId }
                  : {}),
              }
        const hasTargetConfig = Object.keys(targetConfig).length > 0
        return {
          ...(canReuseId && t.existingId ? { id: t.existingId } : {}),
          targetKind: t.targetKind,
          targetId: trimmedTargetId,
          enabled: t.enabled,
          ...(t.messageTemplate.trim() ? { messageTemplate: t.messageTemplate.trim() } : {}),
          ...(t.to.trim() ? { to: t.to.trim() } : {}),
          ...(t.targetKind === 'table'
            ? {
                tableMode: t.tableMode,
                ...(t.upsertKeyColumn.trim() ? { upsertKeyColumn: t.upsertKeyColumn.trim() } : {}),
                ...(t.preservedColumnMappings ? { columnMappings: t.preservedColumnMappings } : {}),
              }
            : {}),
          ...(hasTargetConfig ? { targetConfig } : {}),
        }
      }),
  }
}

type Props = {
  api: PlatformApi
  routeId?: string
  routes: readonly MessageRoute[]
  sources: readonly EventSource[]
  channels: readonly MessageChannel[]
  scripts: readonly ScriptSummary[]
  projects: readonly Project[]
  sessions: readonly Session[]
  tables: readonly TableSummary[]
  machines?: readonly Machine[]
  residentAgents?: readonly ResidentAgent[]
  devices?: readonly DeviceProfile[]
  loading: boolean
  loadError: string | null
  onRefresh: () => void
  onOpenDrawer?: () => void
  onSelectRoute: (routeId?: string) => void
  onSelectSource: (sourceId: string) => void
  onSelectChannel: (channelId: string) => void
  onRoutesMutated: (next: { created?: MessageRoute; updated?: MessageRoute; deletedId?: string }) => void
}

export function MessagesRoutesView({
  api,
  routeId,
  routes,
  sources,
  channels,
  scripts,
  projects,
  sessions,
  tables,
  machines = [],
  residentAgents = [],
  devices = [],
  loading,
  loadError,
  onRefresh,
  onOpenDrawer,
  onSelectRoute,
  onSelectSource,
  onSelectChannel,
  onRoutesMutated,
}: Props) {
  const toast = useToast()
  const formId = useId()
  const currentUserId = api.currentUser?.id || 'self'
  const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
  const selectedRoute = routeId ? routes.find((r) => r.id === routeId) ?? null : null
  const isCreateMode = !routeId

  const [draft, setDraft] = useState<RouteDraft>(() => emptyRouteDraft(currentUserId))
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [discoveredProtocols, setDiscoveredProtocols] = useState<AutomationInventoryItem[]>([])
  const [scopeConfigVersion, setScopeConfigVersion] = useState(0)

  useEffect(() => {
    setFormError(null)
    if (selectedRoute) {
      setDraft(draftFromRoute(selectedRoute))
    } else if (isCreateMode) {
      setDraft(emptyRouteDraft(currentUserId))
    }
  }, [selectedRoute?.id, selectedRoute?.version, isCreateMode, currentUserId])

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const writableProjects = useMemo(
    () => projects.filter((p) => ['owner', 'admin', 'editor'].includes(p.myRole)),
    [projects],
  )
  const writableProjectIds = useMemo(() => new Set(writableProjects.map((p) => p.id)), [writableProjects])
  const scopeOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      ...(isSiteAdmin ? [{ value: 'system', label: '系统全局' }] : []),
      { value: 'personal', label: '个人路由' },
      ...writableProjects.map((p) => ({ value: `project:${p.id}`, label: `项目 · ${p.name}` })),
    ],
    [isSiteAdmin, writableProjects],
  )

  const activeScopeInfo = parseScopeKey(draft.scopeKey)
  const hasProtocolTarget = useMemo(() => draft.targets.some((t) => t.targetKind === 'protocol'), [draft.targets])

  useEffect(() => {
    if (!hasProtocolTarget || api.hasLegacyCredential || typeof api.discoverAutomation !== 'function') return
    const controller = new AbortController()
    const kernelScope: KernelScope = activeScopeInfo.scope
    void api
      .discoverAutomation(
        { scope: kernelScope, ...(activeScopeInfo.projectId ? { scopeId: activeScopeInfo.projectId } : {}), kind: 'protocols' },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) {
          setDiscoveredProtocols(res.items)
          setScopeConfigVersion(res.configVersion)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDiscoveredProtocols([])
      })
    return () => controller.abort()
  }, [api, hasProtocolTarget, activeScopeInfo.scope, activeScopeInfo.projectId])
  const allowedSourceKinds = useMemo(
    () => allowedSourceKindsForScope(activeScopeInfo.scope),
    [activeScopeInfo.scope],
  )
  const ownedMachines = useMemo(
    () => (api.currentUser?.id ? machines.filter((m) => !m.ownerId || m.ownerId === api.currentUser?.id) : machines),
    [machines, api.currentUser?.id],
  )

  const outboundChannels = useMemo(() => channels.filter((c) => c.outboundEnabled), [channels])

  function formatResidentAgentOption(agent: ResidentAgent, includeScopePrefix = false): ChoiceOption<string> {
    const scopePrefix = includeScopePrefix
      ? agent.scope === 'system'
        ? '[系统] '
        : agent.scope === 'project'
          ? `[${(agent.projectId && projectNames.get(agent.projectId)) || '项目'}] `
          : '[个人] '
      : ''
    return {
      value: agent.id,
      label: `${scopePrefix}${agent.name} · ${residentAgentRoleKindLabels[agent.roleKind]}`,
      description: agent.description,
    }
  }

  const systemResidentIds = useMemo(
    () => new Set(residentAgents.filter((a) => a.scope === 'system').map((a) => a.id)),
    [residentAgents],
  )
  const isSystemSession = (s: Session): boolean =>
    s.residentScope === 'system' || Boolean(s.residentAgentId && systemResidentIds.has(s.residentAgentId))

  function sourceRefOptions(kind: RouteSourceKind): ChoiceOption<string>[] {
    switch (kind) {
      case 'system_health':
        return [{ value: 'platform', label: '平台系统健康与报错 (platform)' }]
      case 'project_health': {
        if (activeScopeInfo.projectId) {
          const pname = projectNames.get(activeScopeInfo.projectId) ?? activeScopeInfo.projectId
          return [{ value: activeScopeInfo.projectId, label: `${pname} · 项目健康与报错聚合` }]
        }
        return projects.map((p) => ({ value: p.id, label: `${p.name} · 项目健康与报错聚合` }))
      }
      case 'machine': {
        const list = activeScopeInfo.scope === 'system' ? machines : ownedMachines
        return [
          { value: 'all', label: activeScopeInfo.scope === 'system' ? '全部机器节点 (all)' : '我的全部机器 (all)' },
          ...list.map((m) => ({ value: m.id, label: m.name, description: m.os })),
        ]
      }
      case 'device':
        return [
          { value: 'all', label: '我的全部连接设备 (all)' },
          ...devices.map((d) => ({ value: d.id, label: `${d.name} (${d.endpoint})`, description: d.type })),
        ]
      case 'resident_agent': {
        const scoped = residentAgents.filter((a) => {
          if (activeScopeInfo.scope === 'system') return a.scope === 'system'
          if (activeScopeInfo.scope === 'project') return a.scope === 'project' && (!activeScopeInfo.projectId || a.projectId === activeScopeInfo.projectId)
          return a.scope === 'personal'
        })
        return scoped.map((a) => formatResidentAgentOption(a))
      }
      case 'event_source':
        return sources.map((s) => ({ value: s.id, label: s.name, description: s.kind }))
      case 'session':
        return sessions
          .filter((s) => !s.archivedAt && (activeScopeInfo.scope !== 'system' || isSystemSession(s)))
          .map((s) => ({ value: s.id, label: s.title, description: s.cwd }))
      case 'project_sessions':
        return projects.map((p) => ({ value: p.id, label: `项目全部会话 · ${p.name}` }))
      case 'table': {
        const list =
          activeScopeInfo.scope === 'system'
            ? [...tables]
                .filter((t) => t.scope === 'system' || (t.scope === 'project' && Boolean(t.projectId && writableProjectIds.has(t.projectId))))
                .sort((a, b) => (a.scope === 'system' ? -1 : 0) - (b.scope === 'system' ? -1 : 0))
            : tables
        return list.map((t) => ({
          value: t.id,
          label: t.scope === 'system' ? `[系统] ${t.name}` : t.name,
          description: formatScopeBadge(t.scope, t.projectId, projectNames),
        }))
      }
      case 'script': {
        const list =
          activeScopeInfo.scope === 'system'
            ? [...scripts]
                .filter((s) => s.scope === 'system' || (s.scope === 'project' && Boolean(s.projectId && writableProjectIds.has(s.projectId))))
                .sort((a, b) => (a.scope === 'system' ? -1 : 0) - (b.scope === 'system' ? -1 : 0))
            : scripts
        return list.map((s) => ({
          value: s.id,
          label: s.scope === 'system' ? `[系统] ${s.name}` : s.name,
          description: `${formatScopeBadge(s.scope, s.projectId, projectNames)} · ${s.runtime}`,
        }))
      }
    }
  }

  function targetIdOptions(kind: RouteTargetKind): ChoiceOption<string>[] {
    switch (kind) {
      case 'in_app':
        return [
          { value: currentUserId, label: '我（个人待处理）' },
          { value: 'project_editors', label: '项目可写成员' },
        ]
      case 'channel': {
        const list =
          activeScopeInfo.scope === 'system'
            ? outboundChannels.filter(
                (c) => c.scope === 'system' || (c.scope === 'project' && Boolean(c.projectId && writableProjectIds.has(c.projectId))),
              )
            : outboundChannels
        return list.map((c) => ({
          value: c.id,
          label: activeScopeInfo.scope === 'system' && c.scope === 'system' ? `[系统] ${c.name}` : c.name,
          description: channelProviderLabels[c.provider],
        }))
      }
      case 'resident_agent': {
        if (activeScopeInfo.scope === 'system') {
          return residentAgents
            .filter(
              (a) =>
                a.scope === 'system' ||
                (a.scope === 'project' && Boolean(a.projectId && writableProjectIds.has(a.projectId))),
            )
            .map((a) => formatResidentAgentOption(a, true))
        }
        if (activeScopeInfo.scope === 'project') {
          return residentAgents
            .filter((a) => a.scope === 'project' && (!activeScopeInfo.projectId || a.projectId === activeScopeInfo.projectId))
            .map((a) => formatResidentAgentOption(a))
        }
        return residentAgents
          .filter((a) => a.scope === 'personal')
          .map((a) => formatResidentAgentOption(a))
      }
      case 'session':
        return sessions
          .filter(
            (s) =>
              !s.archivedAt &&
              (activeScopeInfo.scope !== 'system' ||
                isSystemSession(s) ||
                Boolean(s.projectId && writableProjectIds.has(s.projectId))),
          )
          .map((s) => ({ value: s.id, label: s.title }))
      case 'script': {
        const list =
          activeScopeInfo.scope === 'system'
            ? [...scripts]
                .filter((s) => s.scope === 'system' || (s.scope === 'project' && Boolean(s.projectId && writableProjectIds.has(s.projectId))))
                .sort((a, b) => (a.scope === 'system' ? -1 : 0) - (b.scope === 'system' ? -1 : 0))
            : scripts
        return list.map((s) => ({
          value: s.id,
          label: s.scope === 'system' ? `[系统] ${s.name}` : s.name,
          description: formatScopeBadge(s.scope, s.projectId, projectNames),
        }))
      }
      case 'table': {
        const list =
          activeScopeInfo.scope === 'system'
            ? [...tables]
                .filter((t) => t.scope === 'system' || (t.scope === 'project' && Boolean(t.projectId && writableProjectIds.has(t.projectId))))
                .sort((a, b) => (a.scope === 'system' ? -1 : 0) - (b.scope === 'system' ? -1 : 0))
            : tables
        return list.map((t) => ({
          value: t.id,
          label: t.scope === 'system' ? `[系统] ${t.name}` : t.name,
          description: formatScopeBadge(t.scope, t.projectId, projectNames),
        }))
      }
      case 'protocol':
        return discoveredProtocols.map((p) => ({
          value: p.id,
          label: p.name || p.id,
          ...(p.version ? { description: `版本 ${p.version}` } : {}),
        }))
    }
  }

  // Live preview route for the single-route 3-column visualization
  const previewRoute = useMemo<MessageRoute | null>(() => {
    if (!selectedRoute) return null
    const resolveSourceName = (s: SourceDraft) => {
      const opt = sourceRefOptions(s.sourceKind).find((o) => o.value === s.sourceRef)
      return opt?.label || s.sourceRef || routeSourceKindLabels[s.sourceKind]
    }
    const resolveTargetName = (t: TargetDraft) => {
      const opt = targetIdOptions(t.targetKind).find((o) => o.value === t.targetId)
      return opt?.label || t.targetId || routeTargetKindLabels[t.targetKind]
    }
    return {
      ...selectedRoute,
      name: draft.name.trim() || selectedRoute.name,
      deliveryClass: draft.deliveryClass,
      enabled: draft.enabled,
      policy: {
        ...selectedRoute.policy,
        delayExternalSeconds: draft.delayExternalSeconds,
        cooldownSeconds: draft.cooldownSeconds,
      },
      sources: draft.sources
        .filter((s) => s.sourceRef.trim())
        .map((s) => ({
          id: s.key,
          routeId: selectedRoute.id,
          sourceKind: s.sourceKind,
          sourceRef: s.sourceRef,
          sourceName: resolveSourceName(s),
          emitterMode: s.emitterMode,
          eventTypes: s.eventTypesText.split(/[,，\s]+/).filter(Boolean),
          ...(s.severities.length > 0 ? { severities: s.severities } : {}),
          ...(buildSourceFilter(s) ? { filter: buildSourceFilter(s) } : {}),
          createdAt: selectedRoute.createdAt,
        })),
      targets: draft.targets
        .filter((t) => t.targetId.trim())
        .map((t) => ({
          id: t.existingId || t.key,
          routeId: selectedRoute.id,
          targetKind: t.targetKind,
          targetId: t.targetId,
          targetName: resolveTargetName(t),
          enabled: t.enabled,
          status: 'active',
          createdAt: selectedRoute.createdAt,
          updatedAt: selectedRoute.updatedAt,
        })),
    }
  }, [selectedRoute, draft, sources, channels, scripts, projects, sessions, tables, machines, residentAgents, devices, currentUserId])

  const isManagedRoute = Boolean(selectedRoute?.managedByAgentId)
  const managedOwnerAgent = useMemo(
    () => (selectedRoute?.managedByAgentId ? residentAgents.find((a) => a.id === selectedRoute.managedByAgentId) : undefined),
    [residentAgents, selectedRoute?.managedByAgentId],
  )
  const managedReadOnlyHint = managedOwnerAgent
    ? `该路由由常驻职责「${managedOwnerAgent.name}」自动托管，请前往其职责配置中调整`
    : '该路由由常驻自动值班职责托管，请前往对应职责配置中调整'

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (saving || isManagedRoute) return
    if (!draft.name.trim()) {
      setFormError('请填写路由名称。')
      return
    }
    const payload = toRouteInput(draft, selectedRoute?.version)
    if (payload.sources.length === 0) {
      setFormError('请至少配置一个有效的消息源。')
      return
    }
    if (payload.targets.length === 0) {
      setFormError('请至少配置一个有效的目标消费端。')
      return
    }

    setSaving(true)
    setFormError(null)
    try {
      if (hasProtocolTarget) {
        const scopeRef = {
          scope: activeScopeInfo.scope as KernelScope,
          ...(activeScopeInfo.projectId ? { id: activeScopeInfo.projectId } : {}),
        }
        const routeEntry: Record<string, unknown> = {
          ...payload,
          id: selectedRoute?.id || `route_${Date.now().toString(36)}`,
        }
        await api.applyAutomation({
          scope: scopeRef,
          baseVersion: scopeConfigVersion,
          changes: { routes: [routeEntry] },
        })
        toast.success('已提交触发协议路由草案，请前往「配置 · 自动化配置」审批发布。')
        onRefresh()
        return
      }
      if (selectedRoute) {
        const res = await api.updateMessageRoute(selectedRoute.id, payload)
        onRoutesMutated({ updated: res.route })
        toast.success(`已保存路由「${res.route.name}」`)
      } else {
        const res = await api.createMessageRoute(payload)
        onRoutesMutated({ created: res.route })
        onSelectRoute(res.route.id)
        toast.success(`已创建路由「${res.route.name}」`)
      }
    } catch (caught) {
      setFormError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!selectedRoute || deleting || isManagedRoute) return
    setDeleting(true)
    try {
      await api.deleteMessageRoute(selectedRoute.id)
      onRoutesMutated({ deletedId: selectedRoute.id })
      setDeleteConfirmOpen(false)
      onSelectRoute(undefined)
      toast.success(`已删除路由「${selectedRoute.name}」`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeleting(false)
    }
  }

  function addSourceRow() {
    const defaultKind = allowedSourceKinds[0] ?? 'event_source'
    setDraft((cur) => ({
      ...cur,
      sources: [
        ...cur.sources,
        {
          key: `src-${Date.now()}-${cur.sources.length}`,
          sourceKind: defaultKind,
          sourceRef: defaultSourceRefFor(defaultKind, activeScopeInfo.projectId),
          emitterMode: defaultEmitterModeFor(defaultKind),
          eventTypesText: '',
          severities: [],
          routeKey: '',
          keyword: '',
        },
      ],
    }))
  }

  function handleScopeKeyChange(nextScopeKey: string) {
    const nextInfo = parseScopeKey(nextScopeKey)
    const nextAllowed = allowedSourceKindsForScope(nextInfo.scope)
    setDraft((cur) => ({
      ...cur,
      scopeKey: nextScopeKey,
      sources: cur.sources.map((src) => {
        if (!nextAllowed.includes(src.sourceKind)) {
          const fallbackKind: RouteSourceKind = nextInfo.scope === 'system' ? 'system_health' : 'event_source'
          return {
            ...src,
            sourceKind: fallbackKind,
            sourceRef: defaultSourceRefFor(fallbackKind, nextInfo.projectId),
            emitterMode: defaultEmitterModeFor(fallbackKind),
            routeKey: '',
          }
        }
        if (src.sourceKind === 'project_health') {
          return { ...src, sourceRef: nextInfo.projectId ?? '' }
        }
        return src
      }),
    }))
  }

  function addTargetRow() {
    setDraft((cur) => ({
      ...cur,
      targets: [
        ...cur.targets,
        {
          key: `tgt-${Date.now()}-${cur.targets.length}`,
          targetKind: outboundChannels.length > 0 ? 'channel' : 'in_app',
          targetId: outboundChannels[0]?.id ?? currentUserId,
          enabled: true,
          messageTemplate: '',
          to: '',
          tableMode: 'append',
          upsertKeyColumn: '',
        },
      ],
    }))
  }

  const editorForm = (
    <form className="messages-section" onSubmit={(event) => void handleSubmit(event)}>
      <div className="messages-section-head">
        <div className="section-title-group">
          <h2>{selectedRoute ? `路由规则 · ${selectedRoute.name}` : '新建消息路由'}</h2>
          {selectedRoute ? <DeliveryClassBadge deliveryClass={draft.deliveryClass} /> : null}
          {isManagedRoute ? <Badge variant="secondary">职责自动托管</Badge> : null}
        </div>
        <div className="messages-toolbar-actions">
          <label className="msg-inline-switch" title={isManagedRoute ? managedReadOnlyHint : undefined}>
            <Switch
              checked={draft.enabled}
              disabled={saving || isManagedRoute}
              onCheckedChange={(checked) => setDraft((cur) => ({ ...cur, enabled: checked }))}
            />
            <span>{draft.enabled ? '已启用' : '已停用'}</span>
          </label>
          {selectedRoute ? (
            <UIButton
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-destructive"
              aria-label={`删除路由 ${selectedRoute.name}`}
              title={isManagedRoute ? managedReadOnlyHint : '删除路由'}
              disabled={saving || isManagedRoute}
              onClick={() => setDeleteConfirmOpen(true)}
            >
              <Trash2 size={14} />
            </UIButton>
          ) : null}
          <UIButton
            type="submit"
            variant="default"
            size="sm"
            title={isManagedRoute ? managedReadOnlyHint : undefined}
            disabled={saving || isManagedRoute}
          >
            <Save size={13} />
            {saving ? '提交中…' : hasProtocolTarget ? '提交配置草案' : selectedRoute ? '保存路由' : '创建路由'}
          </UIButton>
        </div>
      </div>

      <div className="messages-card msg-route-editor">
      {isManagedRoute ? (
        <Notice tone="info">
          {managedReadOnlyHint}。自动托管路由为只读，无法在此直接修改或删除。
        </Notice>
      ) : null}
      <fieldset disabled={isManagedRoute} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>

      {hasProtocolTarget ? (
        <Notice tone="info">
          包含「触发协议」目标的路由须经自动化配置审批发布；点击「提交配置草案」后可在「配置 · 自动化配置」中预演并批准生效。
        </Notice>
      ) : null}
      {formError ? <Notice tone="error">{formError}</Notice> : null}

      <div className="messages-form-grid">
        {!selectedRoute ? (
          <FormField label="归属空间" required>
            <SelectControl
              label="归属空间"
              value={draft.scopeKey}
              options={scopeOptions}
              disabled={saving}
              onChange={handleScopeKeyChange}
            />
          </FormField>
        ) : null}
        <FormField label="路由名称" htmlFor={`${formId}-name`} required>
          <Input
            id={`${formId}-name`}
            required
            maxLength={120}
            placeholder="例如：项目审批转发、告警通知"
            value={draft.name}
            disabled={saving}
            onChange={(event) => {
              setDraft((cur) => ({ ...cur, name: event.target.value }))
              setFormError(null)
            }}
          />
        </FormField>
        <FormField className={!selectedRoute ? 'messages-span-full' : undefined} label="用途说明" htmlFor={`${formId}-desc`}>
          <Input
            id={`${formId}-desc`}
            maxLength={240}
            placeholder="写一句该路由的用途（选填）"
            value={draft.description}
            disabled={saving}
            onChange={(event) => setDraft((cur) => ({ ...cur, description: event.target.value }))}
          />
        </FormField>
      </div>

      {/* Delivery Class & Policy Bar */}
      <div className="msg-route-policy-box">
        <div className="msg-route-policy-top">
          <div className="msg-route-policy-head">
            <SlidersHorizontal size={13} aria-hidden="true" />
            <strong>投递方式与策略</strong>
          </div>
          <Tabs
            value={draft.deliveryClass}
            onValueChange={(v) => setDraft((cur) => ({ ...cur, deliveryClass: v as RouteDeliveryClass }))}
          >
            <TabsList size="sm" aria-label="投递类别">
              {routeDeliveryClasses.map((cls) => (
                <TabsTrigger key={cls} value={cls} disabled={saving}>
                  {routeDeliveryClassLabels[cls]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="msg-policy-fields">
          <FormField label="防打扰延迟（秒）" htmlFor={`${formId}-delay`}>
            <Input
              id={`${formId}-delay`}
              type="number"
              className="font-mono"
              min={0}
              max={600}
              value={draft.delayExternalSeconds}
              disabled={saving}
              onChange={(event) =>
                setDraft((cur) => ({
                  ...cur,
                  delayExternalSeconds: Math.min(600, Math.max(0, Number(event.target.value) || 0)),
                }))
              }
            />
            <span className="text-xs text-muted-foreground">站内未处理超过此秒数后再推送到外部渠道（0～600 秒）</span>
          </FormField>
          <FormField label="重复告警冷却（秒）" htmlFor={`${formId}-cooldown`}>
            <Input
              id={`${formId}-cooldown`}
              type="number"
              className="font-mono"
              min={0}
              max={86400}
              value={draft.cooldownSeconds}
              disabled={saving}
              onChange={(event) =>
                setDraft((cur) => ({
                  ...cur,
                  cooldownSeconds: Math.min(86400, Math.max(0, Number(event.target.value) || 0)),
                }))
              }
            />
            <div className="msg-cooldown-presets" role="group" aria-label="冷却窗口快捷预设">
              {COOLDOWN_PRESETS.map((preset) => (
                <button
                  key={preset.seconds}
                  type="button"
                  className={`msg-cooldown-preset${draft.cooldownSeconds === preset.seconds ? ' is-active' : ''}`}
                  disabled={saving}
                  onClick={() => setDraft((cur) => ({ ...cur, cooldownSeconds: preset.seconds }))}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </FormField>
        </div>
        <div className="msg-policy-fixed-note">
          <span>消费方式：<strong className="font-medium text-foreground">任一端处理即完成</strong></span>
          <span>超时处理：<strong className="font-medium text-foreground">继续等待</strong></span>
        </div>
      </div>

      {/* Two-side Selector: Left Sources | Right Targets */}
      <div className="msg-route-mn-grid">
        {/* Left: Sources */}
        <div className="msg-route-column" aria-label="消息源配置">
          <div className="msg-route-column-head">
            <strong>消息源</strong>
            <UIButton variant="ghost" size="sm" disabled={saving} onClick={addSourceRow}>
              <Plus size={13} />添加源
            </UIButton>
          </div>
          <div className="msg-route-entries">
            {draft.sources.map((src, idx) => {
              const refOptions = sourceRefOptions(src.sourceKind)
              const kindChoices = allowedSourceKinds.includes(src.sourceKind)
                ? allowedSourceKinds
                : [src.sourceKind, ...allowedSourceKinds]
              const hasPreservedFieldFilter = Boolean(src.preservedFieldPath || src.preservedEqualsValue || src.preservedEquals !== undefined)
              return (
                <div key={src.key} className="msg-route-entry-card">
                  <div className="msg-route-entry-head">
                    <span className="msg-route-entry-tag">
                      <SourceKindIcon kind={src.sourceKind} size={13} />
                      <span>源 #{idx + 1}</span>
                    </span>
                    {draft.sources.length > 1 ? (
                      <UIButton
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={`移除消息源 ${idx + 1}`}
                        disabled={saving}
                        onClick={() =>
                          setDraft((cur) => ({
                            ...cur,
                            sources: cur.sources.filter((item) => item.key !== src.key),
                          }))
                        }
                      >
                        <Trash2 size={12} />
                      </UIButton>
                    ) : null}
                  </div>
                  <div className="msg-route-entry-row">
                    <select
                      aria-label={`消息源 ${idx + 1} 类型`}
                      value={src.sourceKind}
                      disabled={saving}
                      onChange={(event) => {
                        const nextKind = event.target.value as RouteSourceKind
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key
                              ? {
                                  ...item,
                                  sourceKind: nextKind,
                                  sourceRef: defaultSourceRefFor(nextKind, activeScopeInfo.projectId),
                                  emitterMode: defaultEmitterModeFor(nextKind),
                                  routeKey: nextKind === 'resident_agent' ? item.routeKey : '',
                                }
                              : item,
                          ),
                        }))
                      }}
                    >
                      {kindChoices.map((k) => (
                        <option key={k} value={k}>{routeSourceKindLabels[k]}</option>
                      ))}
                    </select>
                    <select
                      aria-label={`消息源 ${idx + 1} 发射模式`}
                      value={src.emitterMode}
                      disabled={saving}
                      onChange={(event) =>
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key ? { ...item, emitterMode: event.target.value as RouteEmitterMode } : item,
                          ),
                        }))
                      }
                    >
                      {routeEmitterModes.map((m) => (
                        <option key={m} value={m}>{routeEmitterModeLabels[m]}</option>
                      ))}
                    </select>
                  </div>
                  {refOptions.length > 0 ? (
                    <select
                      aria-label={`消息源 ${idx + 1} 实例`}
                      value={src.sourceRef}
                      disabled={saving}
                      onChange={(event) =>
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key ? { ...item, sourceRef: event.target.value } : item,
                          ),
                        }))
                      }
                    >
                      <option value="">选择{routeSourceKindLabels[src.sourceKind]}…</option>
                      {refOptions.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      aria-label={`消息源 ${idx + 1} 标识`}
                      placeholder={`输入 ${routeSourceKindLabels[src.sourceKind]} ID`}
                      value={src.sourceRef}
                      disabled={saving}
                      onChange={(event) =>
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key ? { ...item, sourceRef: event.target.value } : item,
                          ),
                        }))
                      }
                    />
                  )}
                  {src.sourceKind === 'resident_agent' ? (
                    <input
                      aria-label={`消息源 ${idx + 1} 路由分发标签`}
                      className="mono"
                      placeholder="路由分发标签 routeKey（如 frontend / ops，匹配 aib event route --key）"
                      value={src.routeKey}
                      disabled={saving}
                      onChange={(event) =>
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key ? { ...item, routeKey: event.target.value } : item,
                          ),
                        }))
                      }
                    />
                  ) : null}
                  <div className="msg-severity-bar" role="group" aria-label={`消息源 ${idx + 1} 严重度分级`}>
                    <span className="msg-severity-label">严重度：</span>
                    {eventSeverities.map((sev) => {
                      const active = src.severities.includes(sev)
                      return (
                        <button
                          key={sev}
                          type="button"
                          className={`msg-severity-pill is-${sev}${active ? ' is-active' : ''}`}
                          aria-pressed={active}
                          disabled={saving}
                          onClick={() =>
                            setDraft((cur) => ({
                              ...cur,
                              sources: cur.sources.map((item) => {
                                if (item.key !== src.key) return item
                                const next = active
                                  ? item.severities.filter((entry) => entry !== sev)
                                  : [...item.severities, sev]
                                return { ...item, severities: next }
                              }),
                            }))
                          }
                        >
                          {eventSeverityLabels[sev]}
                        </button>
                      )
                    })}
                    {src.severities.length === 0 ? <span className="msg-severity-label">全部级别</span> : null}
                  </div>
                  <div className="msg-route-entry-row">
                    <input
                      aria-label={`消息源 ${idx + 1} 事件类型过滤`}
                      className="mono"
                      placeholder="事件类型过滤（逗号分隔，留空为全部）"
                      value={src.eventTypesText}
                      disabled={saving}
                      onChange={(event) =>
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key ? { ...item, eventTypesText: event.target.value } : item,
                          ),
                        }))
                      }
                    />
                    <input
                      aria-label={`消息源 ${idx + 1} 关键词过滤`}
                      placeholder="关键词过滤（可选）"
                      value={src.keyword}
                      disabled={saving}
                      onChange={(event) =>
                        setDraft((cur) => ({
                          ...cur,
                          sources: cur.sources.map((item) =>
                            item.key === src.key ? { ...item, keyword: event.target.value } : item,
                          ),
                        }))
                      }
                    />
                  </div>
                  {hasPreservedFieldFilter ? (
                    <span className="muted-tag mono">
                      保留高级字段过滤：{src.preservedFieldPath || 'field'} ={' '}
                      {src.preservedEqualsValue ?? JSON.stringify(src.preservedEquals)}
                    </span>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>

        {/* Right: Targets */}
        <div className="msg-route-column" aria-label="目标消费端配置">
          <div className="msg-route-column-head">
            <strong>接收目标</strong>
            <UIButton variant="ghost" size="sm" disabled={saving} onClick={addTargetRow}>
              <Plus size={13} />添加目标
            </UIButton>
          </div>
          <div className="msg-route-entries">
            {draft.targets.map((tgt, idx) => {
              const idOptions = targetIdOptions(tgt.targetKind)
              return (
                <div key={tgt.key} className="msg-route-entry-card">
                  <div className="msg-route-entry-head">
                    <span className="msg-route-entry-tag">
                      <TargetIcon kind={tgt.targetKind} size={13} />
                      <span>目标 #{idx + 1}</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <label className="msg-inline-switch">
                        <Switch
                          checked={tgt.enabled}
                          disabled={saving}
                          onCheckedChange={(checked) =>
                            setDraft((cur) => ({
                              ...cur,
                              targets: cur.targets.map((item) =>
                                item.key === tgt.key ? { ...item, enabled: checked } : item,
                              ),
                            }))
                          }
                        />
                        <span>{tgt.enabled ? '启用' : '停用'}</span>
                      </label>
                      {draft.targets.length > 1 ? (
                        <UIButton
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`移除目标 ${idx + 1}`}
                          disabled={saving}
                          onClick={() =>
                            setDraft((cur) => ({
                              ...cur,
                              targets: cur.targets.filter((item) => item.key !== tgt.key),
                            }))
                          }
                        >
                          <Trash2 size={12} />
                        </UIButton>
                      ) : null}
                    </div>
                  </div>
                  <div className="msg-route-entry-row">
                    <select
                      aria-label={`目标 ${idx + 1} 类型`}
                      value={tgt.targetKind}
                      disabled={saving}
                      onChange={(event) => {
                        const nextKind = event.target.value as RouteTargetKind
                        const defaultTarget = nextKind === 'in_app' ? currentUserId : ''
                        setDraft((cur) => ({
                          ...cur,
                          targets: cur.targets.map((item) =>
                            item.key === tgt.key
                              ? {
                                  ...item,
                                  existingId: undefined,
                                  originalTargetKind: undefined,
                                  originalTargetId: undefined,
                                  targetKind: nextKind,
                                  targetId: defaultTarget,
                                  protocolConfig: nextKind === 'protocol' ? normalizeProtocolTargetConfig() : undefined,
                                  preservedColumnMappings: undefined,
                                  preservedTargetConfig: undefined,
                                  preservedRawPayloadColId: undefined,
                                }
                              : item,
                          ),
                        }))
                      }}
                    >
                      {routeTargetKinds.map((k) => (
                        <option key={k} value={k}>{routeTargetKindLabels[k]}</option>
                      ))}
                    </select>
                    {idOptions.length > 0 ? (
                      <select
                        aria-label={`目标 ${idx + 1} 实例`}
                        value={tgt.targetId}
                        disabled={saving}
                        onChange={(event) => {
                          const nextTargetId = event.target.value
                          setDraft((cur) => ({
                            ...cur,
                            targets: cur.targets.map((item) =>
                              item.key === tgt.key
                                ? {
                                    ...item,
                                    targetId: nextTargetId,
                                    ...(nextTargetId !== item.targetId
                                      ? {
                                          existingId: undefined,
                                          originalTargetKind: undefined,
                                          originalTargetId: undefined,
                                          ...(item.targetKind === 'table'
                                            ? {
                                                preservedColumnMappings: undefined,
                                                preservedTargetConfig: undefined,
                                                preservedRawPayloadColId: undefined,
                                              }
                                            : {}),
                                        }
                                      : {}),
                                  }
                                : item,
                            ),
                          }))
                        }}
                      >
                        <option value="">选择{routeTargetKindLabels[tgt.targetKind]}…</option>
                        {idOptions.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        aria-label={`目标 ${idx + 1} 标识`}
                        placeholder={`输入 ${routeTargetKindLabels[tgt.targetKind]} ID`}
                        value={tgt.targetId}
                        disabled={saving}
                        onChange={(event) => {
                          const nextTargetId = event.target.value
                          setDraft((cur) => ({
                            ...cur,
                            targets: cur.targets.map((item) =>
                              item.key === tgt.key
                                ? {
                                    ...item,
                                    targetId: nextTargetId,
                                    ...(nextTargetId !== item.targetId
                                      ? {
                                          existingId: undefined,
                                          originalTargetKind: undefined,
                                          originalTargetId: undefined,
                                          ...(item.targetKind === 'table'
                                            ? {
                                                preservedColumnMappings: undefined,
                                                preservedTargetConfig: undefined,
                                                preservedRawPayloadColId: undefined,
                                              }
                                            : {}),
                                        }
                                      : {}),
                                  }
                                : item,
                            ),
                          }))
                        }}
                      />
                    )}
                  </div>
                  {tgt.targetKind === 'channel' ? (
                    <div className="msg-route-entry-row">
                      <input
                        aria-label={`目标 ${idx + 1} 接收对象覆盖`}
                        placeholder="接收目标覆盖（如 ou_xxx / 邮箱，留空默认）"
                        value={tgt.to}
                        disabled={saving}
                        onChange={(event) =>
                          setDraft((cur) => ({
                            ...cur,
                            targets: cur.targets.map((item) =>
                              item.key === tgt.key ? { ...item, to: event.target.value } : item,
                            ),
                          }))
                        }
                      />
                      <input
                        aria-label={`目标 ${idx + 1} 消息模板`}
                        placeholder="模板，如 {{summary}}"
                        value={tgt.messageTemplate}
                        disabled={saving}
                        onChange={(event) =>
                          setDraft((cur) => ({
                            ...cur,
                            targets: cur.targets.map((item) =>
                              item.key === tgt.key ? { ...item, messageTemplate: event.target.value } : item,
                            ),
                          }))
                        }
                      />
                    </div>
                  ) : null}
                  {tgt.targetKind === 'protocol' ? (
                    <ProtocolRouteTargetEditor
                      index={idx}
                      config={tgt.protocolConfig ?? normalizeProtocolTargetConfig(tgt.preservedTargetConfig)}
                      disabled={saving}
                      onChange={(nextCfg) =>
                        setDraft((cur) => ({
                          ...cur,
                          targets: cur.targets.map((item) =>
                            item.key === tgt.key ? { ...item, protocolConfig: nextCfg } : item,
                          ),
                        }))
                      }
                    />
                  ) : null}
                  {tgt.targetKind === 'table' ? (
                    <>
                      <div className="msg-route-entry-row">
                        <select
                          aria-label={`目标 ${idx + 1} 表格写入模式`}
                          value={tgt.tableMode}
                          disabled={saving}
                          onChange={(event) =>
                            setDraft((cur) => ({
                              ...cur,
                              targets: cur.targets.map((item) =>
                                item.key === tgt.key ? { ...item, tableMode: event.target.value as EventTableWriteMode } : item,
                              ),
                            }))
                          }
                        >
                          <option value="append">追加写入</option>
                          <option value="upsert">按唯一键更新</option>
                        </select>
                        {tgt.tableMode === 'upsert' ? (
                          <input
                            aria-label={`目标 ${idx + 1} 唯一键列`}
                            placeholder="唯一匹配列 ID"
                            value={tgt.upsertKeyColumn}
                            disabled={saving}
                            onChange={(event) =>
                              setDraft((cur) => ({
                                ...cur,
                                targets: cur.targets.map((item) =>
                                  item.key === tgt.key ? { ...item, upsertKeyColumn: event.target.value } : item,
                                ),
                              }))
                            }
                          />
                        ) : null}
                      </div>
                      {(tgt.preservedColumnMappings?.length || tgt.preservedRawPayloadColId) ? (
                        <span className="muted-tag">
                          保留高级列配置：
                          {tgt.preservedColumnMappings?.length ? `${tgt.preservedColumnMappings.length} 条列映射` : ''}
                          {tgt.preservedColumnMappings?.length && tgt.preservedRawPayloadColId ? ' · ' : ''}
                          {tgt.preservedRawPayloadColId ? `原始载荷列 ${tgt.preservedRawPayloadColId}` : ''}
                        </span>
                      ) : null}
                    </>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>
      </div>
      </fieldset>
      </div>
    </form>
  )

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
          {selectedRoute ? (
            <UIButton
              variant="ghost"
              size="icon-sm"
              aria-label="返回路由总览"
              onClick={() => onSelectRoute(undefined)}
            >
              <ArrowLeft size={15} />
            </UIButton>
          ) : null}
          <h1>{selectedRoute ? selectedRoute.name : '消息路由'}</h1>
          {selectedRoute ? <DeliveryClassBadge deliveryClass={selectedRoute.deliveryClass} /> : null}
          {isManagedRoute ? <Badge variant="secondary">职责自动托管</Badge> : null}
        </div>
        <div className="messages-toolbar-actions">
          <UIButton
            variant="ghost"
            size="icon-sm"
            aria-label="刷新路由"
            title="刷新路由"
            disabled={loading}
            onClick={onRefresh}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
          </UIButton>
          {selectedRoute ? (
            <UIButton variant="outline" size="sm" onClick={() => onSelectRoute(undefined)}>
              <Plus size={13} />新建路由
            </UIButton>
          ) : null}
        </div>
      </header>

      <div className="messages-scroll">
        <div className="messages-detail-inner">

          {loadError ? (
            <Notice tone="error">
              <span>加载路由列表失败：{loadError}</span>
              <UIButton variant="ghost" size="sm" onClick={onRefresh}>重试</UIButton>
            </Notice>
          ) : routeId && !selectedRoute && !loading ? (
            <Notice tone="warning">
              <span>未找到指定的路由（{routeId}），可能已被删除。</span>
              <UIButton variant="ghost" size="sm" onClick={() => onSelectRoute(undefined)}>返回路由总览</UIButton>
            </Notice>
          ) : null}

          {selectedRoute && previewRoute ? (
            <>
              <section className="messages-section" aria-label="单路由流向图">
                <div className="messages-section-head">
                  <h2>流向预览</h2>
                  <span className="text-xs text-muted-foreground">
                    {formatScopeBadge(selectedRoute.scope, selectedRoute.projectId, projectNames)} ·{' '}
                    {previewRoute.sources.length} 源 → {previewRoute.targets.length} 目标
                  </span>
                </div>
                <div className="messages-panel">
                  <MessagesFlowGraph
                    routes={[previewRoute]}
                    mode="single-route"
                    focusRouteId={previewRoute.id}
                    onSelectSource={onSelectSource}
                    onSelectChannel={onSelectChannel}
                  />
                </div>
              </section>
              {editorForm}
            </>
          ) : routeId ? (
            loading && !loadError ? (
              <section className="messages-card">
                <p className="muted-note">正在加载路由详情…</p>
              </section>
            ) : null
          ) : (
            <>
              {routes.length > 0 ? (
                <section className="messages-section" aria-label="已配置路由总览">
                  <div className="messages-section-head">
                    <h2>已配置路由</h2>
                  </div>
                  <div className="messages-panel">
                    <div className="messages-divided-list">
                      {routes.map((route) => (
                        <button
                          key={route.id}
                          type="button"
                          className="messages-list-row is-clickable"
                          onClick={() => onSelectRoute(route.id)}
                        >
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <StatusDot tone={route.enabled ? 'online' : 'idle'} label={route.enabled ? '已启用' : '已停用'} />
                              <strong>{route.name}</strong>
                              <DeliveryClassBadge deliveryClass={route.deliveryClass} />
                              {route.managedByAgentId ? <Badge variant="secondary">职责自动托管</Badge> : null}
                            </div>
                            <span className="flat-row-sub">
                              {formatScopeBadge(route.scope, route.projectId, projectNames)} · {route.sources.length} 源 → {route.targets.length} 目标
                              {route.policy.delayExternalSeconds ? ` · 延迟 ${route.policy.delayExternalSeconds}s` : ''}
                              {route.policy.cooldownSeconds ? ` · 冷却 ${route.policy.cooldownSeconds}s` : ''}
                            </span>
                          </div>
                          <span className="text-xs text-muted-foreground">{route.managedByAgentId ? '查看' : '编辑'}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              ) : null}
              {editorForm}
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={deleteConfirmOpen && Boolean(selectedRoute)}
        title={selectedRoute ? `删除路由「${selectedRoute.name}」？` : '删除路由？'}
        description="删除后该路由将立即停止匹配和投递，相关配置无法恢复。"
        confirmLabel="确认删除"
        busyLabel="删除中…"
        variant="danger"
        busy={deleting}
        onCancel={() => { if (!deleting) setDeleteConfirmOpen(false) }}
        onConfirm={() => void handleDelete()}
      />
    </>
  )
}
