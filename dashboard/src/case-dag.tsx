import { useId, useMemo, useState } from 'react'
import { ExternalLink, Layers, RotateCcw, XCircle } from 'lucide-react'
import { Badge } from '@/components/ui'
import { caseStatusLabels } from './kernel-contract'
import type { CaseNodeMetrics, CaseStatus, Session } from './types'
import { CaseMark, WorkerLinks } from './case-tree'

export function formatCaseDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  const totalSec = Math.floor(ms / 1000)
  if (totalSec < 1) return '<1s'
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
}

export function formatCaseTokens(tokens?: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return `${Math.round(tokens)}`
}

function statusBadgeVariant(status: CaseStatus): 'warning' | 'pill' | 'success' | 'secondary' | 'destructive' {
  if (status === 'succeeded') return 'success'
  if (status === 'failed') return 'destructive'
  if (status === 'blocked' || status.startsWith('waiting_')) return 'warning'
  if (status === 'running' || status === 'queued' || status === 'observing') return 'pill'
  return 'secondary'
}

export type DagNode = {
  id: string
  key?: string
  title: string
  protocolId?: string
  status?: CaseStatus
  dependsOn?: string[]
  childCount?: number
  children?: DagNode[]
  workers?: readonly Session[]
  metrics?: CaseNodeMetrics
}

type PositionedNode = {
  node: DagNode
  col: number
  row: number
  x: number
  y: number
}

type DagEdge = {
  from: PositionedNode
  to: PositionedNode
  done: boolean
  active: boolean
}

type DagLayout = {
  cols: PositionedNode[][]
  unresolved: PositionedNode[]
  nodes: PositionedNode[]
  edges: DagEdge[]
  width: number
  height: number
  cardWidth: number
  cardHeight: number
  headerHeight: number
}

function smartNodeLabel(key: string | undefined, title: string): string {
  const cleanTitle = title.trim()
  const cleanKey = key?.trim()
  if (!cleanKey) return cleanTitle
  const lowerTitle = cleanTitle.toLowerCase()
  const lowerKey = cleanKey.toLowerCase()
  if (lowerTitle.startsWith(lowerKey) && (cleanTitle.length === cleanKey.length || /[\s:：·\-—.]/.test(cleanTitle[cleanKey.length]))) {
    return cleanTitle
  }
  return `${cleanKey} · ${cleanTitle}`
}

function computeLayout(items: readonly DagNode[], mode: 'compact' | 'room'): DagLayout {
  const hasLiveStatus = items.some((item) => Boolean(item.status))
  const hasWorkers = items.some((item) => Boolean(item.workers?.length))
  const hasTelemetry = mode === 'room' && items.some((item) => Boolean(item.metrics && (item.metrics.durationMs > 0 || item.metrics.totalTokens > 0)))
  const cardWidth = mode === 'room' ? 256 : 204
  const cardHeight = mode === 'room' ? (hasTelemetry ? 92 : 76) : (hasLiveStatus && hasWorkers ? 54 : 38)
  const colGap = mode === 'room' ? 48 : 36
  const rowGap = mode === 'room' ? 12 : 10
  const padX = mode === 'room' ? 16 : 2
  const padY = mode === 'room' ? 14 : 4
  const headerHeight = mode === 'room' ? 24 : 0

  const byId = new Map(items.map((item) => [item.id, item]))
  const indegree = new Map<string, number>()
  const dependents = new Map<string, DagNode[]>()
  for (const item of items) {
    const deps = (item.dependsOn ?? []).filter((dep, i, list) => list.indexOf(dep) === i)
    indegree.set(item.id, deps.length)
    for (const dep of deps) {
      if (!byId.has(dep)) continue
      const list = dependents.get(dep) ?? []
      list.push(item)
      dependents.set(dep, list)
    }
  }

  const waves: DagNode[][] = []
  let ready = items.filter((item) => !indegree.get(item.id))
  while (ready.length) {
    waves.push(ready)
    const next: DagNode[] = []
    for (const item of ready) {
      indegree.delete(item.id)
      for (const child of dependents.get(item.id) ?? []) {
        const count = (indegree.get(child.id) ?? 1) - 1
        indegree.set(child.id, count)
        if (count === 0) next.push(child)
      }
    }
    ready = next
  }
  const unresolvedItems = items.filter((item) => indegree.has(item.id))
  const allCols = unresolvedItems.length ? [...waves, unresolvedItems] : waves

  const positioned = new Map<string, PositionedNode>()
  const cols: PositionedNode[][] = []
  let maxRows = 1
  for (let c = 0; c < allCols.length; c++) {
    maxRows = Math.max(maxRows, allCols[c].length)
  }
  const canvasInnerHeight = maxRows * cardHeight + Math.max(0, maxRows - 1) * rowGap

  for (let c = 0; c < allCols.length; c++) {
    const colItems = allCols[c]
    const colHeight = colItems.length * cardHeight + Math.max(0, colItems.length - 1) * rowGap
    const offsetY = padY + headerHeight + Math.round((canvasInnerHeight - colHeight) / 2)
    const colNodes: PositionedNode[] = []
    for (let r = 0; r < colItems.length; r++) {
      const node = colItems[r]
      const entry: PositionedNode = {
        node,
        col: c,
        row: r,
        x: padX + c * (cardWidth + colGap),
        y: offsetY + r * (cardHeight + rowGap),
      }
      positioned.set(node.id, entry)
      colNodes.push(entry)
    }
    cols.push(colNodes)
  }

  const edges: DagEdge[] = []
  for (const item of items) {
    const to = positioned.get(item.id)
    if (!to) continue
    for (const dep of item.dependsOn ?? []) {
      const from = positioned.get(dep)
      if (!from || from === to) continue
      edges.push({
        from,
        to,
        done: from.node.status === 'succeeded',
        active: to.node.status === 'running' || to.node.status === 'queued',
      })
    }
  }

  const colCount = Math.max(1, allCols.length)
  const width = padX * 2 + colCount * cardWidth + Math.max(0, colCount - 1) * colGap
  const height = padY * 2 + headerHeight + canvasInnerHeight
  const unresolved = unresolvedItems.map((item) => positioned.get(item.id)!).filter(Boolean)

  return { cols, unresolved, nodes: [...positioned.values()], edges, width, height, cardWidth, cardHeight, headerHeight }
}

function edgePath(edge: DagEdge, cardWidth: number, cardHeight: number) {
  const x1 = edge.from.x + cardWidth
  const y1 = edge.from.y + cardHeight / 2
  const x2 = edge.to.x - 8.5
  const y2 = edge.to.y + cardHeight / 2
  const dx = Math.max(24, Math.abs(x2 - x1) * 0.5)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

export function CaseDagGraph({
  nodes,
  mode = 'compact',
  onOpenNode,
  onOpenSession,
  onRetryNode,
  onCancelNode,
  busyNodeId = null,
  ariaLabel = '事项依赖关系图',
}: {
  nodes: readonly DagNode[]
  mode?: 'compact' | 'room'
  onOpenNode?: (id: string) => void
  onOpenSession?: (id: string) => void
  onRetryNode?: (id: string) => void
  onCancelNode?: (id: string) => void
  busyNodeId?: string | null
  ariaLabel?: string
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [collapsedSubs, setCollapsedSubs] = useState<Record<string, boolean>>({})
  const markerPrefix = useId().replace(/:/g, '')
  const layout = useMemo(() => computeLayout(nodes, mode), [nodes, mode])
  if (!nodes.length) return null

  const byId = new Map(nodes.map((n) => [n.id, n]))
  const hasUnresolved = layout.unresolved.length > 0
  const visibleNested = layout.nodes.map((p) => p.node).filter((n) => n.children?.length && !collapsedSubs[n.id])

  return (
    <div className={`case-dag case-dag--${mode}`} role="region" aria-label={ariaLabel}>
      <div className="case-dag-scroll">
        <div className="case-dag-canvas" style={{ width: layout.width, height: layout.height }}>
          {mode === 'room' && layout.cols.map((col, i) => {
            const first = col[0]
            if (!first) return null
            const isUnresolvedCol = hasUnresolved && i === layout.cols.length - 1
            return (
              <div
                key={i}
                className={`case-dag-col-label${isUnresolvedCol ? ' is-warn' : ''}`}
                style={{ left: first.x, top: 8, width: layout.cardWidth }}
              >
                {isUnresolvedCol ? '依赖缺失或存在循环' : `Wave ${i + 1}`}
              </div>
            )
          })}

          <svg
            className="case-dag-edges"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            aria-hidden="true"
          >
            <defs>
              {(['default', 'done', 'active', 'highlighted'] as const).map((variant) => (
                <marker
                  key={variant}
                  id={`${markerPrefix}-arrow-${variant}`}
                  viewBox="0 0 9 9"
                  refX="1.5"
                  refY="4.5"
                  markerWidth="9"
                  markerHeight="9"
                  markerUnits="userSpaceOnUse"
                  orient="auto"
                >
                  <path
                    className={`case-dag-arrow is-${variant}`}
                    d="M 1 1.5 L 8 4.5 L 1 7.5 z"
                  />
                </marker>
              ))}
            </defs>
            {layout.edges.map((edge) => {
              const highlighted = hoveredId === edge.from.node.id || hoveredId === edge.to.node.id
              const dimmed = hoveredId !== null && !highlighted
              const markerVariant = highlighted
                ? 'highlighted'
                : edge.active
                  ? 'active'
                  : edge.done
                    ? 'done'
                    : 'default'
              const cls = [
                'case-dag-edge',
                edge.done ? 'is-done' : '',
                edge.active ? 'is-active' : '',
                highlighted ? 'is-highlighted' : '',
                dimmed ? 'is-dimmed' : '',
              ].filter(Boolean).join(' ')
              return (
                <path
                  key={`${edge.from.node.id}->${edge.to.node.id}`}
                  className={cls}
                  d={edgePath(edge, layout.cardWidth, layout.cardHeight)}
                  markerEnd={`url(#${markerPrefix}-arrow-${markerVariant})`}
                />
              )
            })}
          </svg>

          {layout.nodes.map(({ node, x, y }) => {
            const subCount = node.children?.length ?? node.childCount ?? 0
            const hasSubGraph = Boolean(node.children?.length)
            const depLabels = (node.dependsOn ?? []).map((id) => byId.get(id)?.key || byId.get(id)?.title || id)
            const label = smartNodeLabel(node.key, node.title)
            const isHovered = hoveredId === node.id
            const isConnected = hoveredId === null || isHovered || layout.edges.some(
              (e) => (e.from.node.id === hoveredId && e.to.node.id === node.id) || (e.to.node.id === hoveredId && e.from.node.id === node.id),
            )
            const hasMetaRow = mode === 'room'
              ? Boolean(node.status || subCount > 0 || node.workers?.length)
              : Boolean(subCount > 0 || node.workers?.length)
            const durText = mode === 'room' && node.metrics ? formatCaseDuration(node.metrics.durationMs) : ''
            const tokText = mode === 'room' && node.metrics ? formatCaseTokens(node.metrics.totalTokens) : ''
            const loopText = mode === 'room' && node.metrics && node.metrics.loops > 0
              ? (node.metrics.maxLoops > 0 ? `重试 ${node.metrics.loops}/${node.metrics.maxLoops}` : `第 ${node.metrics.attempt} 轮`)
              : ''
            const canRetryNode = mode === 'room' && Boolean(onRetryNode) && (node.status === 'failed' || node.status === 'blocked')
            const canCancelNode = mode === 'room' && Boolean(onCancelNode) && (node.status === 'running' || node.status === 'queued' || node.status === 'waiting_dependencies')
            const nodeBusy = busyNodeId === node.id
            const telemetryTitle = node.metrics && node.metrics.totalTokens > 0
              ? `输入 ${node.metrics.inputTokens.toLocaleString()} · 缓存 ${node.metrics.cachedTokens.toLocaleString()} · 输出 ${node.metrics.outputTokens.toLocaleString()}`
              : undefined
            return (
              <article
                key={node.id}
                className={`case-dag-node${!hasMetaRow ? ' is-single-line' : ''}${!isConnected ? ' is-dimmed' : ''}${isHovered ? ' is-hovered' : ''}`}
                data-status={node.status ?? 'planned'}
                style={{ left: x, top: y, width: layout.cardWidth, height: layout.cardHeight }}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
              >
                <div className="case-dag-node-head">
                  {node.status ? <CaseMark status={node.status} /> : null}
                  {onOpenNode ? (
                    <button
                      type="button"
                      className="case-jump case-dag-title"
                      onClick={() => onOpenNode(node.id)}
                      title={node.title}
                    >
                      <span className="case-dag-title-text">{label}</span>
                      {mode === 'room' ? <ExternalLink size={12} className="shrink-0 opacity-60" /> : null}
                    </button>
                  ) : (
                    <strong className="case-dag-title-text" title={node.title}>
                      {label}
                    </strong>
                  )}
                  {(canRetryNode || canCancelNode) ? (
                    <span className="case-dag-node-actions">
                      {canRetryNode ? (
                        <button
                          type="button"
                          className="case-dag-node-action-btn"
                          aria-label={`重试 ${node.title}`}
                          title="重试该里程碑"
                          disabled={Boolean(busyNodeId)}
                          onClick={(e) => {
                            e.stopPropagation()
                            onRetryNode?.(node.id)
                          }}
                        >
                          <RotateCcw size={12} className={nodeBusy ? 'animate-spin' : undefined} />
                        </button>
                      ) : null}
                      {canCancelNode ? (
                        <button
                          type="button"
                          className="case-dag-node-action-btn is-danger"
                          aria-label={`中止 ${node.title}`}
                          title="中止该里程碑"
                          disabled={Boolean(busyNodeId)}
                          onClick={(e) => {
                            e.stopPropagation()
                            onCancelNode?.(node.id)
                          }}
                        >
                          <XCircle size={12} />
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </div>

                {hasMetaRow ? (
                  <div className="case-dag-node-meta">
                    {mode === 'room' && node.status ? (
                      <Badge variant={statusBadgeVariant(node.status)}>{caseStatusLabels[node.status]}</Badge>
                    ) : null}
                    {subCount > 0 ? (
                      hasSubGraph ? (
                        <button
                          type="button"
                          className="case-dag-sub-btn"
                          onClick={() => setCollapsedSubs((prev) => ({ ...prev, [node.id]: !prev[node.id] }))}
                        >
                          <Layers size={11} />{subCount} 个子任务
                        </button>
                      ) : (
                        <span className="case-dag-sub-count"><Layers size={11} />{subCount} 个子任务</span>
                      )
                    ) : null}
                    <WorkerLinks workers={node.workers} open={onOpenSession} />
                  </div>
                ) : null}
                {(durText || tokText || loopText) ? (
                  <div className="case-dag-node-telemetry" title={telemetryTitle}>
                    {durText ? <span>{durText}</span> : null}
                    {tokText ? <span>{tokText} tok</span> : null}
                    {loopText ? <span>{loopText}</span> : null}
                  </div>
                ) : null}
                {depLabels.length > 0 ? (
                  <span className="sr-only">依赖 {depLabels.join('、')}</span>
                ) : null}
              </article>
            )
          })}
        </div>
      </div>

      {visibleNested.map((parent) => (
        <div key={parent.id} className="case-dag-nested">
          <div className="case-dag-nested-head">
            <span>子任务依赖图：{parent.key ? `${parent.key} · ` : ''}{parent.title}</span>
          </div>
          <CaseDagGraph
            nodes={parent.children!}
            mode={mode}
            onOpenNode={onOpenNode}
            onOpenSession={onOpenSession}
            onRetryNode={onRetryNode}
            onCancelNode={onCancelNode}
            busyNodeId={busyNodeId}
            ariaLabel={`${parent.title} 子任务依赖图`}
          />
        </div>
      ))}
    </div>
  )
}
