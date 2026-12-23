import { useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, GitBranch, Layers, Radio, Send } from 'lucide-react'
import type {
  LegacyTopologyEdge,
  MessageRoute,
  RouteDeliveryClass,
  RouteSourceKind,
  RouteTargetKind,
} from './message-contract'
import {
  routeDeliveryClassLabels,
  routeSourceLabel,
  routeTargetKindLabels,
} from './message-contract'
import { DeliveryClassIcon, SourceKindIcon, TargetIcon } from './messages-icons'
import { UIButton as Button } from '@/components/ui'

type FlowNodeKind = 'source' | 'route' | 'target'

type FlowSourceNode = {
  id: string
  label: string
  subtitle: string
  sourceKind: RouteSourceKind
  sourceRef: string
  active: boolean
}

type FlowRouteNode = {
  id: string
  label: string
  subtitle: string
  deliveryClass: RouteDeliveryClass
  enabled: boolean
  isLegacy: boolean
  routeId?: string
  subscriptionId?: string
}

type FlowTargetNode = {
  id: string
  label: string
  subtitle: string
  targetKind: RouteTargetKind
  targetId: string
  status: 'active' | 'paused_auth'
}

type FlowEdge = {
  id: string
  fromCol: 'source' | 'route'
  fromId: string
  toId: string
  routeNodeId: string
  isLegacy: boolean
  enabled: boolean
}

type Props = {
  routes: readonly MessageRoute[]
  legacyEdges?: readonly LegacyTopologyEdge[]
  mode?: 'global' | 'single-route'
  focusRouteId?: string
  maxItemsPerColumn?: number
  onSelectRoute?: (routeId: string) => void
  onSelectSource?: (sourceId: string) => void
  onSelectChannel?: (channelId: string) => void
}

const NODE_HEIGHT = 58
const NODE_GAP = 10
const PAD_Y = 16
const VIEW_WIDTH = 860
const COL_WIDTH = 224
const COL_X = {
  source: 16,
  route: 318,
  target: 620,
}

function cubicPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(40, (x2 - x1) * 0.48)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

export function MessagesFlowGraph({
  routes,
  legacyEdges = [],
  mode = 'global',
  focusRouteId,
  maxItemsPerColumn = 8,
  onSelectRoute,
  onSelectSource,
  onSelectChannel,
}: Props) {
  const [expanded, setExpanded] = useState(false)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [pinnedKey, setPinnedKey] = useState<string | null>(null)

  const activeFocusKey = hoveredKey ?? pinnedKey

  const graph = useMemo(() => {
    const visibleRoutes =
      mode === 'single-route' && focusRouteId
        ? routes.filter((r) => r.id === focusRouteId)
        : routes
    const visibleLegacy = mode === 'single-route' ? [] : legacyEdges

    const sourceMap = new Map<string, FlowSourceNode>()
    const routeNodes: FlowRouteNode[] = []
    const targetMap = new Map<string, FlowTargetNode>()
    const edges: FlowEdge[] = []

    for (const route of visibleRoutes) {
      const routeNodeId = `route:${route.id}`
      const cooldownSuffix = route.policy.cooldownSeconds ? ` · 冷却 ${route.policy.cooldownSeconds}s` : ''
      routeNodes.push({
        id: routeNodeId,
        label: route.name,
        subtitle: `${routeDeliveryClassLabels[route.deliveryClass]} · ${route.sources.length}→${route.targets.length}${cooldownSuffix}`,
        deliveryClass: route.deliveryClass,
        enabled: route.enabled,
        isLegacy: false,
        routeId: route.id,
      })

      for (const src of route.sources) {
        const srcKey = `src:${src.sourceKind}:${src.sourceRef}`
        const routeKeyTag =
          src.sourceKind === 'resident_agent' && src.filter?.fieldPath === 'routeKey' && src.filter.equalsValue
            ? ` · #${src.filter.equalsValue}`
            : ''
        const sevTag = src.severities && src.severities.length > 0 ? ` · ${src.severities.join('/')}` : ''
        const kindLabel = routeSourceLabel(src.sourceKind, route.scope)
        const personalScope = src.sourceKind === 'my_case_interactions'
          ? '本人发起 · 含新项目'
          : src.sourceKind === 'project_sessions' && route.scope === 'personal' ? '仅个人空间' : ''
        const defaultLabel =
          src.sourceKind === 'personal_health'
            ? '个人健康与报错'
            : src.sourceKind === 'system_health'
              ? '系统健康与报错'
              : src.sourceKind === 'project_health'
                ? '项目健康与报错'
                : src.sourceKind === 'machine' && src.sourceRef === 'all'
                  ? '全部机器节点'
                  : src.sourceKind === 'device' && src.sourceRef === 'all'
                    ? '全部连接设备'
                    : src.sourceRef || kindLabel
        if (!sourceMap.has(srcKey)) {
          sourceMap.set(srcKey, {
            id: srcKey,
            label: personalScope ? kindLabel : src.sourceName || defaultLabel,
            subtitle: `${personalScope || kindLabel}${routeKeyTag}${sevTag}`,
            sourceKind: src.sourceKind,
            sourceRef: src.sourceRef,
            active: route.enabled,
          })
        } else if (route.enabled) {
          sourceMap.get(srcKey)!.active = true
        }
        edges.push({
          id: `e:${srcKey}->${routeNodeId}`,
          fromCol: 'source',
          fromId: srcKey,
          toId: routeNodeId,
          routeNodeId,
          isLegacy: false,
          enabled: route.enabled,
        })
      }

      for (const tgt of route.targets) {
        const tgtKey = `tgt:${tgt.targetKind}:${tgt.targetId}`
        if (!targetMap.has(tgtKey)) {
          targetMap.set(tgtKey, {
            id: tgtKey,
            label: tgt.targetName || tgt.targetId || routeTargetKindLabels[tgt.targetKind],
            subtitle: routeTargetKindLabels[tgt.targetKind],
            targetKind: tgt.targetKind,
            targetId: tgt.targetId,
            status: tgt.status,
          })
        } else if (tgt.status === 'paused_auth') {
          targetMap.get(tgtKey)!.status = 'paused_auth'
        }
        edges.push({
          id: `e:${routeNodeId}->${tgtKey}`,
          fromCol: 'route',
          fromId: routeNodeId,
          toId: tgtKey,
          routeNodeId,
          isLegacy: false,
          enabled: route.enabled && tgt.enabled,
        })
      }
    }

    // Project legacy subscriptions into the 3-column flow as compact direct-route hubs
    for (const edge of visibleLegacy) {
      const srcKey = `src:event_source:${edge.sourceId}`
      if (!sourceMap.has(srcKey)) {
        sourceMap.set(srcKey, {
          id: srcKey,
          label: edge.sourceName,
          subtitle: '事件源',
          sourceKind: 'event_source',
          sourceRef: edge.sourceId,
          active: edge.enabled,
        })
      }
      const tgtKey = `tgt:${edge.targetKind}:${edge.targetId}`
      if (!targetMap.has(tgtKey)) {
        targetMap.set(tgtKey, {
          id: tgtKey,
          label: edge.targetName,
          subtitle: routeTargetKindLabels[edge.targetKind],
          targetKind: edge.targetKind,
          targetId: edge.targetId,
          status: edge.status,
        })
      }
      const routeNodeId = `legacy:${edge.subscriptionId}`
      routeNodes.push({
        id: routeNodeId,
        label: '直连订阅',
        subtitle: `${edge.sourceName} → ${edge.targetName}`,
        deliveryClass: 'notification',
        enabled: edge.enabled,
        isLegacy: true,
        subscriptionId: edge.subscriptionId,
      })
      edges.push({
        id: `e:${srcKey}->${routeNodeId}`,
        fromCol: 'source',
        fromId: srcKey,
        toId: routeNodeId,
        routeNodeId,
        isLegacy: true,
        enabled: edge.enabled,
      })
      edges.push({
        id: `e:${routeNodeId}->${tgtKey}`,
        fromCol: 'route',
        fromId: routeNodeId,
        toId: tgtKey,
        routeNodeId,
        isLegacy: true,
        enabled: edge.enabled,
      })
    }

    const allSources = [...sourceMap.values()]
    const allTargets = [...targetMap.values()]
    const limit = mode === 'single-route' || expanded ? Number.POSITIVE_INFINITY : maxItemsPerColumn

    const shownSources = allSources.slice(0, limit)
    const shownRoutes = routeNodes.slice(0, limit)
    const shownTargets = allTargets.slice(0, limit)

    const visibleNodeIds = new Set([
      ...shownSources.map((n) => n.id),
      ...shownRoutes.map((n) => n.id),
      ...shownTargets.map((n) => n.id),
    ])

    const visibleEdges = edges.filter((e) => visibleNodeIds.has(e.fromId) && visibleNodeIds.has(e.toId))
    const hiddenCount =
      Math.max(0, allSources.length - shownSources.length) +
      Math.max(0, routeNodes.length - shownRoutes.length) +
      Math.max(0, allTargets.length - shownTargets.length)

    return {
      sources: shownSources,
      routes: shownRoutes,
      targets: shownTargets,
      edges: visibleEdges,
      totalSources: allSources.length,
      totalRoutes: routeNodes.length,
      totalTargets: allTargets.length,
      hiddenCount,
    }
  }, [routes, legacyEdges, mode, focusRouteId, expanded, maxItemsPerColumn])

  // Compute highlighted connected subgraph when hovering or pinning any node
  const highlight = useMemo(() => {
    if (!activeFocusKey) return null
    const highlightedNodes = new Set<string>([activeFocusKey])
    const highlightedRoutes = new Set<string>()
    const highlightedEdges = new Set<string>()

    // Find all route hubs touching the focused node
    for (const edge of graph.edges) {
      if (edge.fromId === activeFocusKey || edge.toId === activeFocusKey || edge.routeNodeId === activeFocusKey) {
        highlightedRoutes.add(edge.routeNodeId)
      }
    }
    // Highlight complete upstream + downstream paths through those routes
    for (const edge of graph.edges) {
      if (highlightedRoutes.has(edge.routeNodeId)) {
        // When hovering a source or target specifically, keep its connected routes + the opposite side of those routes
        if (activeFocusKey.startsWith('src:') && edge.fromCol === 'source' && edge.fromId !== activeFocusKey) continue
        if (activeFocusKey.startsWith('tgt:') && edge.fromCol === 'route' && edge.toId !== activeFocusKey) continue
        highlightedEdges.add(edge.id)
        highlightedNodes.add(edge.fromId)
        highlightedNodes.add(edge.toId)
      }
    }
    return { nodes: highlightedNodes, edges: highlightedEdges }
  }, [activeFocusKey, graph.edges])

  const maxRows = Math.max(graph.sources.length, graph.routes.length, graph.targets.length, 1)
  const canvasHeight = PAD_Y * 2 + maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * NODE_GAP

  const nodeY = (index: number, count: number) => {
    const colHeight = count * NODE_HEIGHT + Math.max(0, count - 1) * NODE_GAP
    const startY = PAD_Y + (canvasHeight - PAD_Y * 2 - colHeight) / 2
    return startY + index * (NODE_HEIGHT + NODE_GAP)
  }

  const posMap = new Map<string, { x: number; y: number }>()
  graph.sources.forEach((n, idx) => posMap.set(n.id, { x: COL_X.source, y: nodeY(idx, graph.sources.length) }))
  graph.routes.forEach((n, idx) => posMap.set(n.id, { x: COL_X.route, y: nodeY(idx, graph.routes.length) }))
  graph.targets.forEach((n, idx) => posMap.set(n.id, { x: COL_X.target, y: nodeY(idx, graph.targets.length) }))

  function handleNodeClick(kind: FlowNodeKind, id: string, meta?: { routeId?: string; sourceKind?: RouteSourceKind; sourceRef?: string; targetKind?: RouteTargetKind; targetId?: string }) {
    setPinnedKey((cur) => (cur === id ? null : id))
    if (kind === 'route' && meta?.routeId && onSelectRoute) {
      onSelectRoute(meta.routeId)
    } else if (kind === 'source' && meta?.sourceKind === 'event_source' && meta.sourceRef && onSelectSource) {
      onSelectSource(meta.sourceRef)
    } else if (kind === 'target' && meta?.targetKind === 'channel' && meta.targetId && onSelectChannel) {
      onSelectChannel(meta.targetId)
    }
  }

  if (graph.routes.length === 0 && graph.sources.length === 0 && graph.targets.length === 0) {
    return (
      <div className="msg-flow-empty" role="region" aria-label="消息流向图">
        <Layers size={22} strokeWidth={1.6} aria-hidden="true" />
        <p>暂无已配置的消息流向。创建路由或添加事件源订阅后，将在此展示三列流向拓扑。</p>
      </div>
    )
  }

  return (
    <div
      className="msg-flow-shell"
      role="region"
      aria-label={mode === 'single-route' ? '单路由三列流向图' : '消息流向全景图'}
      onMouseLeave={() => setHoveredKey(null)}
    >
      <div className="msg-flow-header">
        <div className="msg-flow-lane-labels" aria-hidden="true">
          <span>
            <Radio size={13} />消息源
          </span>
          <span>
            <GitBranch size={13} />路由
          </span>
          <span>
            <Send size={13} />目标渠道
          </span>
        </div>
        {mode === 'global' && (graph.hiddenCount > 0 || expanded) ? (
          <Button variant="ghost" size="sm" onClick={() => setExpanded((v) => !v)}>
            {expanded ? (
              <>
                <ChevronUp size={13} />收起（仅显示前 {maxItemsPerColumn} 项）
              </>
            ) : (
              <>
                <ChevronDown size={13} />展开全部（还有 {graph.hiddenCount} 项）
              </>
            )}
          </Button>
        ) : null}
      </div>

      <div className="msg-flow-viewport">
        <svg
          className="msg-flow-svg"
          viewBox={`0 0 ${VIEW_WIDTH} ${canvasHeight}`}
          style={{ minHeight: Math.max(120, canvasHeight) }}
          role="img"
          aria-label="消息源到路由再到消费端的三列流向连线"
        >
          {/* Bezier connector edges */}
          <g className="msg-flow-edges">
            {graph.edges.map((edge) => {
              const fromPos = posMap.get(edge.fromId)
              const toPos = posMap.get(edge.toId)
              if (!fromPos || !toPos) return null
              const x1 = fromPos.x + COL_WIDTH
              const y1 = fromPos.y + NODE_HEIGHT / 2
              const x2 = toPos.x
              const y2 = toPos.y + NODE_HEIGHT / 2
              const isHighlighted = highlight ? highlight.edges.has(edge.id) : false
              const isDimmed = Boolean(highlight && !isHighlighted)
              return (
                <path
                  key={edge.id}
                  d={cubicPath(x1, y1, x2, y2)}
                  className={`msg-flow-edge${edge.isLegacy ? ' is-legacy' : ''}${!edge.enabled ? ' is-disabled' : ''}${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                />
              )
            })}
          </g>
        </svg>

        {/* Interactive HTML overlay columns aligned with SVG coordinates */}
        <div className="msg-flow-columns" style={{ height: canvasHeight }}>
          {/* Column 1: Sources */}
          <div className="msg-flow-col" data-lane="source">
            {graph.sources.map((node, idx) => {
              const y = nodeY(idx, graph.sources.length)
              const isHighlighted = highlight?.nodes.has(node.id) ?? false
              const isDimmed = Boolean(highlight && !isHighlighted)
              return (
                <button
                  key={node.id}
                  type="button"
                  style={{ top: y, height: NODE_HEIGHT }}
                  className={`msg-flow-node is-source${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}${!node.active ? ' is-muted' : ''}`}
                  onMouseEnter={() => setHoveredKey(node.id)}
                  onFocus={() => setHoveredKey(node.id)}
                  onBlur={() => setHoveredKey(null)}
                  onClick={() => handleNodeClick('source', node.id, { sourceKind: node.sourceKind, sourceRef: node.sourceRef })}
                >
                  <span className="msg-flow-node-icon">
                    <SourceKindIcon kind={node.sourceKind} size={14} />
                  </span>
                  <span className="msg-flow-node-body">
                    <strong>{node.label}</strong>
                    <span>{node.subtitle}</span>
                  </span>
                </button>
              )
            })}
          </div>

          {/* Column 2: Routes */}
          <div className="msg-flow-col" data-lane="route">
            {graph.routes.map((node, idx) => {
              const y = nodeY(idx, graph.routes.length)
              const isHighlighted = highlight?.nodes.has(node.id) ?? false
              const isDimmed = Boolean(highlight && !isHighlighted)
              return (
                <button
                  key={node.id}
                  type="button"
                  style={{ top: y, height: NODE_HEIGHT }}
                  className={`msg-flow-node is-route${node.isLegacy ? ' is-legacy' : ''}${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}${!node.enabled ? ' is-muted' : ''}`}
                  onMouseEnter={() => setHoveredKey(node.id)}
                  onFocus={() => setHoveredKey(node.id)}
                  onBlur={() => setHoveredKey(null)}
                  onClick={() => handleNodeClick('route', node.id, { routeId: node.routeId })}
                >
                  <span className="msg-flow-node-icon">
                    {node.isLegacy ? <GitBranch size={14} aria-hidden="true" /> : <DeliveryClassIcon deliveryClass={node.deliveryClass} size={14} />}
                  </span>
                  <span className="msg-flow-node-body">
                    <strong>{node.label}</strong>
                    <span>{node.isLegacy ? '历史直连' : node.subtitle}</span>
                  </span>
                  <span className={`msg-status-dot ${node.enabled ? 'is-online' : 'is-idle'}`} aria-hidden="true" />
                </button>
              )
            })}
          </div>

          {/* Column 3: Targets */}
          <div className="msg-flow-col" data-lane="target">
            {graph.targets.map((node, idx) => {
              const y = nodeY(idx, graph.targets.length)
              const isHighlighted = highlight?.nodes.has(node.id) ?? false
              const isDimmed = Boolean(highlight && !isHighlighted)
              return (
                <button
                  key={node.id}
                  type="button"
                  style={{ top: y, height: NODE_HEIGHT }}
                  className={`msg-flow-node is-target${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}${node.status === 'paused_auth' ? ' is-warning' : ''}`}
                  onMouseEnter={() => setHoveredKey(node.id)}
                  onFocus={() => setHoveredKey(node.id)}
                  onBlur={() => setHoveredKey(null)}
                  onClick={() => handleNodeClick('target', node.id, { targetKind: node.targetKind, targetId: node.targetId })}
                >
                  <span className="msg-flow-node-icon">
                    <TargetIcon kind={node.targetKind} size={14} />
                  </span>
                  <span className="msg-flow-node-body">
                    <strong>{node.label}</strong>
                    <span>{node.status === 'paused_auth' ? '授权暂停' : node.subtitle}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
