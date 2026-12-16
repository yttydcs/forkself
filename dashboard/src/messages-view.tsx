import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlatformApi } from './api'
import type {
  EventSource,
  LegacyTopologyEdge,
  MessageBatchRun,
  MessageChannel,
  MessageRoute,
  MessageScope,
  MessageSelection,
} from './message-contract'
import { MessagesChannelsView } from './messages-channels-view'
import { MessagesInboxView } from './messages-inbox-view'
import { MessagesOverviewView } from './messages-overview-view'
import { MessagesRoutesView } from './messages-routes-view'
import { MessagesRunsView } from './messages-runs-view'
import { MessagesSourcesView } from './messages-sources-view'
import type { DeviceProfile } from './device-resource-contract'
import type { ScriptSummary } from './script-contract'
import type { TableSummary } from './table-contract'
import { EnsureToastProvider } from './toast'
import type { Machine, Project, ResidentAgent, Session } from './types'
import { errorMessage } from './use-platform'
import './messages.css'

export type MessagesTreeSnapshot = {
  routes: MessageRoute[]
  sources: EventSource[]
  channels: MessageChannel[]
  runs: MessageBatchRun[]
  openInteractionCount: number
}

type Props = {
  api: PlatformApi
  active: boolean
  selection?: MessageSelection
  /** Legacy compatibility prop when mounted standalone without selection */
  tab?: 'sources' | 'channels'
  projects?: readonly Project[]
  sessions?: readonly Session[]
  tables?: readonly TableSummary[]
  machines?: readonly Machine[]
  residentAgents?: readonly ResidentAgent[]
  devices?: readonly DeviceProfile[]
  /** Shared global open interaction count (when controlled by InformationWorkspace) */
  openInteractionCount?: number
  /** Single outer sequenced loader for shared global openCount when controlled */
  onRefreshOpenCount?: () => void
  onSelect?: (next: MessageSelection) => void
  onOpenDrawer?: () => void
  onOpenSession?: (sessionId: string) => void
  onTablesChanged?: () => void
  onTreeDataChanged?: (snapshot: Partial<MessagesTreeSnapshot>) => void
}

export function MessagesView(props: Props) {
  return (
    <EnsureToastProvider>
      <MessagesViewInner {...props} />
    </EnsureToastProvider>
  )
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

function summarizeRejected(results: PromiseSettledResult<unknown>[], labels: string[]): string | null {
  const failures: string[] = []
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.status === 'rejected') {
      failures.push(`${labels[i] ?? '空间'}（${errorMessage(r.reason)}）`)
    }
  }
  return failures.length > 0 ? failures.join('；') : null
}

function MessagesViewInner({
  api,
  active,
  selection: controlledSelection,
  tab,
  projects = [],
  sessions = [],
  tables = [],
  machines = [],
  residentAgents: controlledResidentAgents,
  devices: controlledDevices,
  openInteractionCount: controlledOpenInteractionCount,
  onRefreshOpenCount,
  onSelect,
  onOpenDrawer,
  onOpenSession,
  onTablesChanged,
  onTreeDataChanged,
}: Props) {
  const [internalSelection, setInternalSelection] = useState<MessageSelection>(() => ({
    view: tab ?? 'overview',
  }))

  useEffect(() => {
    if (!controlledSelection && tab) {
      setInternalSelection((cur) => (cur.view === tab ? cur : { view: tab }))
    }
  }, [controlledSelection, tab])

  const selection = controlledSelection ?? internalSelection
  const setSelection = useCallback(
    (next: MessageSelection) => {
      if (onSelect) onSelect(next)
      else setInternalSelection(next)
    },
    [onSelect],
  )

  // Collections & explicit per-domain errors (never silently swallow failures!)
  const [routes, setRoutes] = useState<MessageRoute[]>([])
  const [legacyEdges, setLegacyEdges] = useState<LegacyTopologyEdge[]>([])
  const [sources, setSources] = useState<EventSource[]>([])
  const [channels, setChannels] = useState<MessageChannel[]>([])
  const [scripts, setScripts] = useState<ScriptSummary[]>([])
  const [systemTables, setSystemTables] = useState<TableSummary[]>([])
  const [runs, setRuns] = useState<MessageBatchRun[]>([])
  const [internalResidentAgents, setInternalResidentAgents] = useState<ResidentAgent[]>([])
  const [internalDevices, setInternalDevices] = useState<DeviceProfile[]>([])
  const [internalOpenInteractionCount, setInternalOpenInteractionCount] = useState(0)
  const isOpenCountControlled = controlledOpenInteractionCount !== undefined
  const effectiveOpenInteractionCount = controlledOpenInteractionCount ?? internalOpenInteractionCount
  const effectiveResidentAgents = controlledResidentAgents ?? internalResidentAgents
  const effectiveDevices = controlledDevices ?? internalDevices
  const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
  const effectiveTables = useMemo(
    () => (isSiteAdmin && systemTables.length > 0 ? dedupeById([...systemTables, ...tables]) : tables),
    [isSiteAdmin, systemTables, tables],
  )

  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<{
    routes: string | null
    sources: string | null
    channels: string | null
    runs: string | null
    overview: string | null
  }>({ routes: null, sources: null, channels: null, runs: null, overview: null })
  const [listRevision, setListRevision] = useState(0)
  const requestSeqRef = useRef(0)

  const projectIdsKey = projects.map((p) => p.id).join(',')

  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const controller = new AbortController()
    const seq = ++requestSeqRef.current
    setLoading(true)

    const scopePairs: Array<{ scope: MessageScope; projectId?: string; label: string }> = [
      ...(isSiteAdmin ? [{ scope: 'system' as const, label: '系统全局' }] : []),
      { scope: 'personal', label: '个人空间' },
      ...projects.map((p) => ({ scope: 'project' as const, projectId: p.id, label: `项目「${p.name}」` })),
    ]
    const scopeLabels = scopePairs.map((p) => p.label)

    void Promise.all([
      Promise.allSettled(scopePairs.map((pair) => api.eventSources({ scope: pair.scope, projectId: pair.projectId }, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.channels({ scope: pair.scope, projectId: pair.projectId }, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.scripts({ scope: pair.scope, projectId: pair.projectId }, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.getMessageTopology({ scope: pair.scope, projectId: pair.projectId }, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.listMessageRuns({ scope: pair.scope, projectId: pair.projectId, limit: 30 }, controller.signal))),
      isOpenCountControlled
        ? Promise.resolve(null)
        : api.listMessageInteractions({ status: 'open', limit: 1 }, controller.signal).then(
            (res) => ({ status: 'fulfilled' as const, value: res }),
            (reason) => ({ status: 'rejected' as const, reason }),
          ),
    ])
      .then(([srcResults, chanResults, scriptResults, topoResults, runResults, inboxResult]) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return

        const nextSources: EventSource[] = []
        for (const r of srcResults) if (r.status === 'fulfilled') nextSources.push(...r.value.sources)
        const dedupSources = dedupeById(nextSources)
        setSources(dedupSources)

        const nextChannels: MessageChannel[] = []
        for (const r of chanResults) if (r.status === 'fulfilled') nextChannels.push(...r.value.channels)
        const dedupChannels = dedupeById(nextChannels)
        setChannels(dedupChannels)

        const nextScripts: ScriptSummary[] = []
        for (const r of scriptResults) if (r.status === 'fulfilled') nextScripts.push(...r.value.scripts)
        setScripts(dedupeById(nextScripts))

        const nextRoutes: MessageRoute[] = []
        const nextLegacyEdges: LegacyTopologyEdge[] = []
        const seenSub = new Set<string>()
        for (const r of topoResults) {
          if (r.status === 'fulfilled') {
            nextRoutes.push(...r.value.routes)
            for (const edge of r.value.legacyEdges) {
              if (!seenSub.has(edge.subscriptionId)) {
                seenSub.add(edge.subscriptionId)
                nextLegacyEdges.push(edge)
              }
            }
          }
        }
        const dedupRoutes = dedupeById(nextRoutes)
        setRoutes(dedupRoutes)
        setLegacyEdges(nextLegacyEdges)

        const nextRuns: MessageBatchRun[] = []
        for (const r of runResults) if (r.status === 'fulfilled') nextRuns.push(...r.value.runs)
        const dedupRuns = dedupeById(nextRuns)
        setRuns(dedupRuns)

        let nextOpenCount: number | undefined
        if (inboxResult && inboxResult.status === 'fulfilled') {
          const resolvedOpenCount = inboxResult.value.openCount
          nextOpenCount = resolvedOpenCount
          setInternalOpenInteractionCount(resolvedOpenCount)
        }

        const sourcesErr = summarizeRejected(srcResults, scopeLabels)
        const channelsErr = summarizeRejected(chanResults, scopeLabels)
        const routesErr = summarizeRejected(topoResults, scopeLabels)
        const runsErr = summarizeRejected(runResults, scopeLabels)
        const overviewParts = [
          routesErr ? `路由/拓扑：${routesErr}` : null,
          sourcesErr ? `事件源：${sourcesErr}` : null,
          channelsErr ? `渠道：${channelsErr}` : null,
          runsErr ? `批量运行：${runsErr}` : null,
          inboxResult && inboxResult.status === 'rejected' ? `待处理：${errorMessage(inboxResult.reason)}` : null,
        ].filter(Boolean)

        setErrors({
          sources: sourcesErr,
          channels: channelsErr,
          routes: routesErr,
          runs: runsErr,
          overview: overviewParts.length > 0 ? overviewParts.join(' | ') : null,
        })

        onTreeDataChanged?.({
          routes: dedupRoutes,
          sources: dedupSources,
          channels: dedupChannels,
          runs: dedupRuns,
          ...(nextOpenCount !== undefined ? { openInteractionCount: nextOpenCount } : {}),
        })
      })
      .finally(() => {
        if (!controller.signal.aborted && seq === requestSeqRef.current) setLoading(false)
      })

    return () => controller.abort()
  }, [api, active, isSiteAdmin, projectIdsKey, listRevision, isOpenCountControlled])

  // Optional non-blocking fallback loaders when residentAgents / devices / system tables are not supplied by outer shell
  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const controller = new AbortController()
    if (controlledResidentAgents === undefined && typeof api.listResidentAgents === 'function') {
      void api.listResidentAgents({}, controller.signal)
        .then((res) => { if (!controller.signal.aborted) setInternalResidentAgents(res.agents) })
        .catch(() => {})
    }
    if (controlledDevices === undefined && typeof api.deviceResources === 'function') {
      void api.deviceResources(controller.signal)
        .then((res) => { if (!controller.signal.aborted) setInternalDevices(res.entries) })
        .catch(() => {})
    }
    if (isSiteAdmin && typeof api.tables === 'function') {
      void api.tables({ scope: 'system' }, controller.signal)
        .then((res) => { if (!controller.signal.aborted) setSystemTables(res.tables) })
        .catch(() => {})
    } else {
      setSystemTables([])
    }
    return () => controller.abort()
  }, [api, active, isSiteAdmin, listRevision, controlledResidentAgents, controlledDevices])

  const triggerRefresh = useCallback(() => {
    setListRevision((n) => n + 1)
    onRefreshOpenCount?.()
  }, [onRefreshOpenCount])

  const handleRoutesMutated = useCallback(
    ({ created, updated, deletedId }: { created?: MessageRoute; updated?: MessageRoute; deletedId?: string }) => {
      setRoutes((prev) => {
        const next = created
          ? [created, ...prev.filter((r) => r.id !== created.id)]
          : updated
            ? prev.map((r) => (r.id === updated.id ? updated : r))
            : deletedId
              ? prev.filter((r) => r.id !== deletedId)
              : prev
        onTreeDataChanged?.({ routes: next })
        return next
      })
      triggerRefresh()
    },
    [onTreeDataChanged, triggerRefresh],
  )

  const handleSourcesMutated = useCallback(
    ({ created, deletedId }: { created?: EventSource; deletedId?: string }) => {
      setSources((prev) => {
        const next = created
          ? [created, ...prev.filter((s) => s.id !== created.id)]
          : deletedId
            ? prev.filter((s) => s.id !== deletedId)
            : prev
        onTreeDataChanged?.({ sources: next })
        return next
      })
      triggerRefresh()
    },
    [onTreeDataChanged, triggerRefresh],
  )

  const handleChannelsMutated = useCallback(
    ({ created, updated, deletedId }: { created?: MessageChannel; updated?: MessageChannel; deletedId?: string }) => {
      setChannels((prev) => {
        const next = created
          ? [created, ...prev.filter((c) => c.id !== created.id)]
          : updated
            ? prev.map((c) => (c.id === updated.id ? updated : c))
            : deletedId
              ? prev.filter((c) => c.id !== deletedId)
              : prev
        onTreeDataChanged?.({ channels: next })
        return next
      })
      // Channel create/update/delete may auto-create or update associated ingress eventSource & topology edges
      triggerRefresh()
    },
    [onTreeDataChanged, triggerRefresh],
  )

  const handleRunsMutated = useCallback(
    ({ created, updated }: { created?: MessageBatchRun; updated?: MessageBatchRun }) => {
      setRuns((prev) => {
        const next = created
          ? [created, ...prev.filter((r) => r.id !== created.id)]
          : updated
            ? prev.some((r) => r.id === updated.id)
              ? prev.map((r) => (r.id === updated.id ? updated : r))
              : [updated, ...prev]
            : prev
        onTreeDataChanged?.({ runs: next })
        return next
      })
    },
    [onTreeDataChanged],
  )

  const handleOpenCountChanged = useCallback(
    (count: number) => {
      if (isOpenCountControlled) {
        if (onRefreshOpenCount) {
          onRefreshOpenCount()
        } else {
          onTreeDataChanged?.({ openInteractionCount: count })
        }
        return
      }
      setInternalOpenInteractionCount(count)
      onTreeDataChanged?.({ openInteractionCount: count })
    },
    [isOpenCountControlled, onRefreshOpenCount, onTreeDataChanged],
  )

  const shellLabel = useMemo(() => {
    switch (selection.view) {
      case 'overview':
        return '消息流向全景'
      case 'inbox':
        return '待处理'
      case 'routes':
        return '消息路由'
      case 'sources':
        return '事件源'
      case 'channels':
        return '收发渠道'
      case 'runs':
        return '批量运行'
    }
  }, [selection.view])

  return (
    <section className="messages-shell" aria-label={shellLabel}>
      {selection.view === 'overview' ? (
        <MessagesOverviewView
          routes={routes}
          legacyEdges={legacyEdges}
          sources={sources}
          channels={channels}
          runs={runs}
          openInteractionCount={effectiveOpenInteractionCount}
          projects={projects}
          loading={loading}
          loadError={errors.overview}
          onRefresh={triggerRefresh}
          onOpenDrawer={onOpenDrawer}
          onSelect={setSelection}
        />
      ) : selection.view === 'inbox' ? (
        <MessagesInboxView
          api={api}
          active={active}
          projects={projects}
          onOpenDrawer={onOpenDrawer}
          onOpenSession={onOpenSession}
          onOpenCountChanged={handleOpenCountChanged}
        />
      ) : selection.view === 'routes' ? (
        <MessagesRoutesView
          api={api}
          routeId={selection.routeId}
          routes={routes}
          sources={sources}
          channels={channels}
          scripts={scripts}
          projects={projects}
          sessions={sessions}
          tables={effectiveTables}
          machines={machines}
          residentAgents={effectiveResidentAgents}
          devices={effectiveDevices}
          loading={loading}
          loadError={errors.routes}
          onRefresh={triggerRefresh}
          onOpenDrawer={onOpenDrawer}
          onSelectRoute={(routeId) => setSelection({ view: 'routes', ...(routeId ? { routeId } : {}) })}
          onSelectSource={(sourceId) => setSelection({ view: 'sources', sourceId })}
          onSelectChannel={(channelId) => setSelection({ view: 'channels', channelId })}
          onRoutesMutated={handleRoutesMutated}
        />
      ) : selection.view === 'sources' ? (
        <MessagesSourcesView
          api={api}
          active={active}
          sourceId={selection.sourceId}
          sources={sources}
          routes={routes}
          channels={channels}
          scripts={scripts}
          projects={projects}
          sessions={sessions}
          tables={effectiveTables}
          loading={loading}
          loadError={errors.sources}
          onRefresh={triggerRefresh}
          onOpenDrawer={onOpenDrawer}
          onSelectSource={(sourceId) => setSelection({ view: 'sources', ...(sourceId ? { sourceId } : {}) })}
          onSelectRoute={(routeId) => setSelection({ view: 'routes', routeId })}
          onTablesChanged={onTablesChanged}
          onSubscriptionsChanged={triggerRefresh}
          onSourcesMutated={handleSourcesMutated}
        />
      ) : selection.view === 'channels' ? (
        <MessagesChannelsView
          api={api}
          channelId={selection.channelId}
          channels={channels}
          routes={routes}
          legacyEdges={legacyEdges}
          projects={projects}
          loading={loading}
          loadError={errors.channels}
          onRefresh={triggerRefresh}
          onOpenDrawer={onOpenDrawer}
          onSelectChannel={(channelId) => setSelection({ view: 'channels', ...(channelId ? { channelId } : {}) })}
          onSelectRoute={(routeId) => setSelection({ view: 'routes', routeId })}
          onChannelsMutated={handleChannelsMutated}
        />
      ) : (
        <MessagesRunsView
          api={api}
          active={active}
          runId={selection.runId}
          prefillTableId={selection.prefillTableId}
          runs={runs}
          scripts={scripts}
          tables={effectiveTables}
          routes={routes}
          projects={projects}
          loading={loading}
          loadError={errors.runs}
          onRefresh={triggerRefresh}
          onOpenDrawer={onOpenDrawer}
          onSelectRun={(runId) => setSelection({ view: 'runs', ...(runId ? { runId } : {}) })}
          onRunsMutated={handleRunsMutated}
        />
      )}
    </section>
  )
}
