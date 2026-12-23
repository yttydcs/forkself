import {
  Activity,
  Bell,
  Bot,
  Briefcase,
  FileCode2,
  FolderKanban,
  GitBranch,
  Inbox,
  Mail,
  MessageSquare,
  Monitor,
  Radio,
  Send,
  Server,
  ShieldAlert,
  Table2,
  Webhook,
  Zap,
} from 'lucide-react'
import type {
  ChannelConnectionStatus,
  ChannelProvider,
  DeliveryTargetKind,
  EventTargetKind,
  MessageChannel,
  MessageScope,
  RouteDeliveryClass,
  RouteSourceKind,
  RouteTargetKind,
} from './message-contract'
import { routeDeliveryClassLabels } from './message-contract'

export function ProviderIcon({ provider, size = 15 }: { provider: ChannelProvider; size?: number }) {
  switch (provider) {
    case 'webhook':
      return <Webhook size={size} aria-hidden="true" />
    case 'feishu':
      return <MessageSquare size={size} aria-hidden="true" />
    case 'dingtalk':
      return <Send size={size} aria-hidden="true" />
    case 'email':
      return <Mail size={size} aria-hidden="true" />
  }
}

export function TargetIcon({ kind, size = 14 }: { kind: EventTargetKind | RouteTargetKind | DeliveryTargetKind; size?: number }) {
  switch (kind) {
    case 'in_app':
      return <Inbox size={size} aria-hidden="true" />
    case 'resident_agent':
      return <Bot size={size} aria-hidden="true" />
    case 'session':
      return <MessageSquare size={size} aria-hidden="true" />
    case 'script':
      return <FileCode2 size={size} aria-hidden="true" />
    case 'table':
      return <Table2 size={size} aria-hidden="true" />
    case 'channel':
      return <Send size={size} aria-hidden="true" />
    case 'case':
      return <Briefcase size={size} aria-hidden="true" />
  }
}

export function SourceKindIcon({ kind, size = 14 }: { kind: RouteSourceKind; size?: number }) {
  switch (kind) {
    case 'event_source':
      return <Radio size={size} aria-hidden="true" />
    case 'resident_agent':
      return <Bot size={size} aria-hidden="true" />
    case 'system_health':
      return <ShieldAlert size={size} aria-hidden="true" />
    case 'personal_health':
    case 'project_health':
      return <Activity size={size} aria-hidden="true" />
    case 'machine':
      return <Monitor size={size} aria-hidden="true" />
    case 'device':
      return <Server size={size} aria-hidden="true" />
    case 'session':
      return <MessageSquare size={size} aria-hidden="true" />
    case 'project_sessions':
      return <FolderKanban size={size} aria-hidden="true" />
    case 'my_case_interactions':
      return <Briefcase size={size} aria-hidden="true" />
    case 'table':
      return <Table2 size={size} aria-hidden="true" />
    case 'script':
      return <FileCode2 size={size} aria-hidden="true" />
  }
}

export function DeliveryClassIcon({ deliveryClass, size = 13 }: { deliveryClass: RouteDeliveryClass; size?: number }) {
  switch (deliveryClass) {
    case 'interaction':
      return <Inbox size={size} aria-hidden="true" />
    case 'bulk':
      return <Zap size={size} aria-hidden="true" />
    case 'conversation':
      return <MessageSquare size={size} aria-hidden="true" />
    default:
      return <Bell size={size} aria-hidden="true" />
  }
}

export function DeliveryClassBadge({ deliveryClass }: { deliveryClass: RouteDeliveryClass }) {
  return (
    <span className={`msg-class-badge msg-class-${deliveryClass}`}>
      <DeliveryClassIcon deliveryClass={deliveryClass} size={11} />
      <span>{routeDeliveryClassLabels[deliveryClass]}</span>
    </span>
  )
}

export type ChannelVisualTone = 'online' | 'error' | 'outbound-only' | 'idle'

export function channelVisualTone(channel: Pick<MessageChannel, 'status' | 'connected' | 'inboundEnabled' | 'outboundEnabled'>): ChannelVisualTone {
  if (channel.status === 'error') return 'error'
  if (channel.connected || channel.status === 'connected') return 'online'
  if (!channel.inboundEnabled && channel.outboundEnabled) return 'outbound-only'
  return 'idle'
}

export function channelStatusDotTitle(
  channel: Pick<MessageChannel, 'status' | 'connected' | 'inboundEnabled' | 'outboundEnabled'>,
): string {
  const tone = channelVisualTone(channel)
  switch (tone) {
    case 'online':
      return '在线'
    case 'error':
      return '连接异常'
    case 'outbound-only':
      return '仅外发'
    default:
      return channel.status === 'connecting' ? '连接中' : '待机'
  }
}

export function StatusDot({
  tone,
  label,
}: {
  tone: 'online' | 'error' | 'warning' | 'outbound-only' | 'idle' | 'running'
  label: string
}) {
  return <span className={`msg-status-dot is-${tone}`} aria-label={label} />
}

export function routeStatusTone(enabled: boolean): 'online' | 'idle' {
  return enabled ? 'online' : 'idle'
}

export function channelConnectionTone(status: ChannelConnectionStatus, connected: boolean): 'online' | 'error' | 'warning' | 'idle' {
  if (status === 'error') return 'error'
  if (connected || status === 'connected') return 'online'
  if (status === 'connecting') return 'warning'
  return 'idle'
}

export function formatScopeBadge(scope: MessageScope, projectId: string | undefined, projectNames: ReadonlyMap<string, string>): string {
  if (scope === 'system') return '系统全局'
  if (scope === 'personal') return '个人'
  return projectId ? (projectNames.get(projectId) ?? '项目') : '项目'
}

export function RouteBadgeIcon({ size = 14 }: { size?: number }) {
  return <GitBranch size={size} aria-hidden="true" />
}
