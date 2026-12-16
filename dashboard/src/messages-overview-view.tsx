import { useMemo } from 'react'
import {
  ArrowRight,
  GitBranch,
  Inbox,
  Menu,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Zap,
} from 'lucide-react'
import type {
  EventSource,
  LegacyTopologyEdge,
  MessageBatchRun,
  MessageChannel,
  MessageRoute,
  MessageSelection,
} from './message-contract'
import { batchRunStatusLabels } from './message-contract'
import { MessagesFlowGraph } from './messages-flow-graph'
import { DeliveryClassBadge, StatusDot, formatScopeBadge } from './messages-icons'
import type { Project } from './types'
import { Notice, Tooltip } from './ui'
import { Badge, UIButton } from '@/components/ui'

type Props = {
  routes: readonly MessageRoute[]
  legacyEdges: readonly LegacyTopologyEdge[]
  sources: readonly EventSource[]
  channels: readonly MessageChannel[]
  runs: readonly MessageBatchRun[]
  openInteractionCount: number
  projects: readonly Project[]
  loading: boolean
  loadError: string | null
  onRefresh: () => void
  onOpenDrawer?: () => void
  onSelect: (next: MessageSelection) => void
}

export function MessagesOverviewView({
  routes,
  legacyEdges,
  sources,
  channels,
  runs,
  openInteractionCount,
  projects,
  loading,
  loadError,
  onRefresh,
  onOpenDrawer,
  onSelect,
}: Props) {
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const connectedChannels = channels.filter((c) => c.connected || c.status === 'connected').length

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
          <h1>消息流向全景</h1>
        </div>
        <div className="messages-toolbar-actions">
          <Tooltip content="刷新消息全景">
            <UIButton
              variant="ghost"
              size="icon-sm"
              aria-label="刷新消息全景"
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
            </UIButton>
          </Tooltip>
          <UIButton variant="outline" size="sm" onClick={() => onSelect({ view: 'channels' })}>
            <Plus size={13} />新建渠道
          </UIButton>
          <UIButton variant="default" size="sm" onClick={() => onSelect({ view: 'routes' })}>
            <Plus size={13} />新建路由
          </UIButton>
        </div>
      </header>

      <div className="messages-scroll">
        <div className="messages-detail-inner">

        {loadError ? (
          <Notice tone="error">
            <span>部分消息数据加载失败：{loadError}</span>
            <UIButton variant="ghost" size="sm" onClick={onRefresh}>重试</UIButton>
          </Notice>
        ) : null}

        {openInteractionCount > 0 ? (
          <div className="msg-pending-banner" role="region" aria-label="待处理提醒">
            <div className="msg-pending-banner-main">
              <Inbox size={15} aria-hidden="true" />
              <span>
                有 <strong>{openInteractionCount}</strong> 项跨端待处理审批或提问等待确认
              </span>
            </div>
            <UIButton variant="default" size="sm" onClick={() => onSelect({ view: 'inbox' })}>
              前往处理 <ArrowRight size={13} />
            </UIButton>
          </div>
        ) : null}

        {/* Unified 4-column metric bar */}
        <div className="msg-kpi-strip">
          <button type="button" className="msg-kpi-cell" onClick={() => onSelect({ view: 'inbox' })}>
            <span className="msg-kpi-label">
              <Inbox size={13} aria-hidden="true" />待处理
            </span>
            <strong>{openInteractionCount}</strong>
          </button>
          <button type="button" className="msg-kpi-cell" onClick={() => onSelect({ view: 'routes' })}>
            <span className="msg-kpi-label">
              <GitBranch size={13} aria-hidden="true" />路由
            </span>
            <strong>{routes.length}</strong>
          </button>
          <button type="button" className="msg-kpi-cell" onClick={() => onSelect({ view: 'sources' })}>
            <span className="msg-kpi-label">
              <Radio size={13} aria-hidden="true" />事件源
            </span>
            <strong>{sources.length}</strong>
          </button>
          <button type="button" className="msg-kpi-cell" onClick={() => onSelect({ view: 'channels' })}>
            <span className="msg-kpi-label">
              <Send size={13} aria-hidden="true" />在线渠道
            </span>
            <strong>{connectedChannels}/{channels.length}</strong>
          </button>
        </div>

        {/* 3-Column Fixed-Lane Flow Graph */}
        <section className="messages-section" aria-label="全局消息流向图">
          <div className="messages-section-head">
            <h2>消息流向</h2>
            <span className="text-xs text-muted-foreground">悬停或点击节点可高亮完整路径</span>
          </div>
          <div className="messages-panel">
            <MessagesFlowGraph
              routes={routes}
              legacyEdges={legacyEdges}
              mode="global"
              onSelectRoute={(routeId) => onSelect({ view: 'routes', routeId })}
              onSelectSource={(sourceId) => onSelect({ view: 'sources', sourceId })}
              onSelectChannel={(channelId) => onSelect({ view: 'channels', channelId })}
            />
          </div>
        </section>

        {/* Recent Routes & Batch Runs */}
        <div className="messages-form-grid">
          <section className="messages-section" aria-label="最近路由">
            <div className="messages-section-head">
              <h2>活跃路由</h2>
              <UIButton variant="ghost" size="sm" onClick={() => onSelect({ view: 'routes' })}>
                管理路由
              </UIButton>
            </div>
            <div className="messages-panel">
              {routes.length === 0 ? (
                <p className="messages-panel-empty">还没有配置消息路由。</p>
              ) : (
                <div className="messages-divided-list">
                  {routes.slice(0, 5).map((route) => (
                    <div className="messages-list-row" key={route.id}>
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <StatusDot tone={route.enabled ? 'online' : 'idle'} label={route.enabled ? '已启用' : '已停用'} />
                          <strong>{route.name}</strong>
                          <DeliveryClassBadge deliveryClass={route.deliveryClass} />
                        </div>
                        <span className="flat-row-sub">
                          {formatScopeBadge(route.scope, route.projectId, projectNames)} · {route.sources.length} 源 → {route.targets.length} 目标
                        </span>
                      </div>
                      <UIButton variant="ghost" size="sm" onClick={() => onSelect({ view: 'routes', routeId: route.id })}>
                        编辑
                      </UIButton>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="messages-section" aria-label="最近批量运行">
            <div className="messages-section-head">
              <h2>最近批量运行</h2>
              <UIButton variant="ghost" size="sm" onClick={() => onSelect({ view: 'runs' })}>
                新建批次
              </UIButton>
            </div>
            <div className="messages-panel">
              {runs.length === 0 ? (
                <p className="messages-panel-empty">还没有批量运行记录。</p>
              ) : (
                <div className="messages-divided-list">
                  {runs.slice(0, 5).map((run) => (
                    <div className="messages-list-row" key={run.id}>
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <Zap size={13} className="text-muted-foreground" aria-hidden="true" />
                          <strong>{run.name}</strong>
                          <Badge variant="secondary">{batchRunStatusLabels[run.status]}</Badge>
                        </div>
                        <span className="flat-row-sub">
                          成功 {run.succeededItems} / 失败 {run.failedItems} / 共 {run.totalItems} 项
                        </span>
                      </div>
                      <UIButton variant="ghost" size="sm" onClick={() => onSelect({ view: 'runs', runId: run.id })}>
                        详情
                      </UIButton>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
        </div>
      </div>
    </>
  )
}
