import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Check,
  Clock,
  Columns2,
  Copy,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Monitor,
  RefreshCw,
  Square,
  Terminal,
} from 'lucide-react'
import type { PlatformApi } from './api'
import {
  formatRunDuration,
  isScriptRunActive,
  scriptRunStatusLabels,
  scriptRunTriggerLabels,
} from './script-contract'
import type { ScriptLogChunk, ScriptRun, ScriptRunStatus } from './script-contract'
import { EnsureToastProvider, useToast } from './toast'
import { Notice, Tooltip, time } from './ui'
import { Badge, UIButton } from '@/components/ui'
import { errorMessage } from './use-platform'
import { ScriptMilestoneTrack } from './script-milestone-track'
import './scripts-workspace.css'

const LOG_POLL_MS = 1200
const MAX_TERMINAL_DRAIN_PAGES = 2000

export function ScriptStatusBadge({ status }: { status: ScriptRunStatus }) {
  const active = isScriptRunActive(status)
  return (
    <span className={`script-status-badge script-status-${status}`}>
      {active ? <Loader2 size={11} className="is-spinning" aria-hidden="true" /> : null}
      <span>{scriptRunStatusLabels[status]}</span>
    </span>
  )
}

export function ScriptRunLogViewer({
  api,
  run: initialRun,
  active = true,
  canCancel = true,
  onRunUpdated,
  onOpenInSplitPane,
}: {
  api: PlatformApi
  run: ScriptRun
  active?: boolean
  canCancel?: boolean
  onRunUpdated?: (run: ScriptRun) => void
  onOpenInSplitPane?: (run: ScriptRun) => void
}) {
  const toast = useToast()
  const [run, setRun] = useState<ScriptRun>(initialRun)
  const [chunks, setChunks] = useState<ScriptLogChunk[]>([])
  const [loading, setLoading] = useState(true)
  const [canceling, setCanceling] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const nextSeqRef = useRef<number>(0)
  const seenSeqRef = useRef<Set<number>>(new Set())
  const terminalRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef<boolean>(true)
  const generationRef = useRef<number>(0)
  const requestSeqRef = useRef<number>(0)
  const inFlightTokenRef = useRef<number | null>(null)
  const initialStatusRef = useRef<ScriptRunStatus>(initialRun.status)
  initialStatusRef.current = initialRun.status
  const onRunUpdatedRef = useRef(onRunUpdated)
  onRunUpdatedRef.current = onRunUpdated

  useEffect(() => {
    generationRef.current += 1
    inFlightTokenRef.current = null
    setRun(initialRun)
    setChunks([])
    setLoading(true)
    setError(null)
    nextSeqRef.current = 0
    seenSeqRef.current = new Set()
    stickToBottomRef.current = true
  }, [initialRun.id])

  const fetchNext = useCallback(
    async (signal?: AbortSignal): Promise<ScriptRun | null> => {
      if (inFlightTokenRef.current !== null) return null
      const gen = generationRef.current
      const token = ++requestSeqRef.current
      inFlightTokenRef.current = token
      try {
        let latestRun: ScriptRun | null = null
        for (let page = 0; page < MAX_TERMINAL_DRAIN_PAGES; page += 1) {
          const prevSeq = nextSeqRef.current
          const res = await api.scriptRunLogs(initialRun.id, prevSeq, signal)
          if (signal?.aborted || generationRef.current !== gen) return null

          latestRun = res.run
          setRun(res.run)
          onRunUpdatedRef.current?.(res.run)

          let maxChunkSeq = prevSeq
          if (res.chunks.length > 0) {
            const fresh: ScriptLogChunk[] = []
            for (const chunk of res.chunks) {
              if (chunk.seq > maxChunkSeq) maxChunkSeq = chunk.seq
              if (!seenSeqRef.current.has(chunk.seq)) {
                seenSeqRef.current.add(chunk.seq)
                fresh.push(chunk)
              }
            }
            if (fresh.length > 0) {
              setChunks((prev) => [...prev, ...fresh])
            }
          }

          const advancedSeq = Math.max(prevSeq, res.nextSeq, maxChunkSeq)
          nextSeqRef.current = advancedSeq
          setError(null)
          setLoading(false)

          // While the run is still active, yield back to the poll timer;
          // once terminal, drain all remaining paginated log pages sequentially.
          if (isScriptRunActive(res.run.status)) {
            break
          }
          if (res.chunks.length === 0 || advancedSeq <= prevSeq) {
            break
          }
        }
        return latestRun
      } catch (caught) {
        if (!signal?.aborted && generationRef.current === gen) {
          setError(errorMessage(caught))
        }
        return null
      } finally {
        if (inFlightTokenRef.current === token) {
          inFlightTokenRef.current = null
        }
        if (!signal?.aborted && generationRef.current === gen) {
          setLoading(false)
        }
      }
    },
    [api, initialRun.id],
  )

  useEffect(() => {
    if (!active) return
    let disposed = false
    let timer: number | undefined
    const controller = new AbortController()

    const poll = async () => {
      const latest = await fetchNext(controller.signal)
      if (disposed || controller.signal.aborted) return
      const status = latest?.status ?? initialStatusRef.current
      if (isScriptRunActive(status)) {
        timer = window.setTimeout(() => void poll(), LOG_POLL_MS)
      }
    }

    void poll()
    return () => {
      disposed = true
      controller.abort()
      inFlightTokenRef.current = null
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [active, fetchNext])

  useEffect(() => {
    const el = terminalRef.current
    if (!el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [chunks.length])

  async function handleCancel() {
    if (canceling || !isScriptRunActive(run.status)) return
    setCanceling(true)
    try {
      const res = await api.cancelScriptRun(run.id)
      setRun(res.run)
      onRunUpdatedRef.current?.(res.run)
      toast.info('已请求取消脚本运行')
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setCanceling(false)
    }
  }

  async function handleCopyLogs() {
    const text = chunks.map((chunk) => chunk.text).join('')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      toast.success('已复制运行日志')
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('无法写入剪贴板')
    }
  }

  const running = isScriptRunActive(run.status)

  return (
    <div className="script-log-console" aria-label={`运行日志 ${run.id}`}>
      <div className="script-log-header">
        <div className="script-log-meta">
          <ScriptStatusBadge status={run.status} />
          <Badge variant="secondary">{scriptRunTriggerLabels[run.trigger]}</Badge>
          {run.machineName || run.machineId ? (
            <Badge variant="secondary">
              <Monitor size={11} aria-hidden="true" />
              {run.machineName || run.machineId}
            </Badge>
          ) : null}
          {run.branch ? (
            <Badge variant="secondary">
              <GitBranch size={11} aria-hidden="true" />
              {run.branch}
            </Badge>
          ) : null}
          {run.commitSha ? (
            <Badge variant="secondary" className="font-mono">
              <GitCommitHorizontal size={11} aria-hidden="true" />
              {run.commitSha.slice(0, 8)}
            </Badge>
          ) : null}
          <Badge variant="secondary" className="tabular-nums">
            <Clock size={11} aria-hidden="true" />
            {formatRunDuration(run)}
          </Badge>
          {run.exitCode !== undefined ? (
            <Badge variant="secondary" className="font-mono">退出码 {run.exitCode}</Badge>
          ) : null}
          {run.createdAt ? <span className="text-xs text-muted-foreground">{time(run.createdAt)}</span> : null}
        </div>

        <div className="script-log-actions">
          {running && canCancel ? (
            <UIButton variant="destructive" size="sm" disabled={canceling} onClick={() => void handleCancel()}>
              <Square size={12} />{canceling ? '停止中…' : '停止运行'}
            </UIButton>
          ) : null}
          {onOpenInSplitPane ? (
            <UIButton variant="ghost" size="sm" onClick={() => onOpenInSplitPane(run)}>
              <Columns2 size={13} />分屏查看
            </UIButton>
          ) : null}
          <Tooltip content="刷新日志">
            <UIButton variant="ghost" size="icon-sm" aria-label="刷新日志" onClick={() => void fetchNext()}>
              <RefreshCw size={13} />
            </UIButton>
          </Tooltip>
          <Tooltip content="复制日志">
            <UIButton variant="ghost" size="icon-sm" aria-label="复制日志" disabled={chunks.length === 0} onClick={() => void handleCopyLogs()}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </UIButton>
          </Tooltip>
        </div>
      </div>

      {run.progress && (run.progress.milestones.length > 0 || run.progress.percent !== undefined) ? (
        <ScriptMilestoneTrack progress={run.progress} runStatus={run.status} inPane />
      ) : null}

      {error ? (
        <div style={{ padding: '8px 14px 0' }}>
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
      {run.error ? (
        <div style={{ padding: '8px 14px 0' }}>
          <Notice tone="error">{run.error}</Notice>
        </div>
      ) : null}

      <div
        ref={terminalRef}
        className="script-log-terminal"
        role="log"
        aria-live={running ? 'polite' : 'off'}
        onScroll={(event) => {
          const el = event.currentTarget
          stickToBottomRef.current = el.scrollHeight - (el.scrollTop + el.clientHeight) < 36
        }}
      >
        {loading && chunks.length === 0 ? (
          <span className="script-log-empty" role="status">正在加载日志…</span>
        ) : chunks.length > 0 ? (
          chunks.map((chunk) => (
            <span key={chunk.seq} className={`script-log-chunk-${chunk.stream}`}>
              {chunk.text}
            </span>
          ))
        ) : (
          <span className="script-log-empty">{running ? '等待输出…' : '这次运行没有输出日志'}</span>
        )}
      </div>
    </div>
  )
}

export function ScriptRunPane({
  api,
  runId,
  active,
  leadingAction,
  actions,
  onRunLoaded,
}: {
  api: PlatformApi
  runId: string
  active: boolean
  leadingAction?: ReactNode
  actions?: ReactNode
  onRunLoaded?: (run: ScriptRun) => void
}) {
  return (
    <EnsureToastProvider>
      <ScriptRunPaneInner
        api={api}
        runId={runId}
        active={active}
        leadingAction={leadingAction}
        actions={actions}
        onRunLoaded={onRunLoaded}
      />
    </EnsureToastProvider>
  )
}

function ScriptRunPaneInner({
  api,
  runId,
  active,
  leadingAction,
  actions,
  onRunLoaded,
}: {
  api: PlatformApi
  runId: string
  active: boolean
  leadingAction?: ReactNode
  actions?: ReactNode
  onRunLoaded?: (run: ScriptRun) => void
}) {
  const [run, setRun] = useState<ScriptRun | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const onRunLoadedRef = useRef(onRunLoaded)
  onRunLoadedRef.current = onRunLoaded

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.scriptRun(runId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setRun(res.run)
        onRunLoadedRef.current?.(res.run)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, runId, reloadTick])

  const paneTitle = run?.scriptName ? `脚本日志 · ${run.scriptName}` : `脚本运行 · ${runId}`

  return (
    <section className="remote-pane script-run-pane" aria-label={paneTitle}>
      <header className="remote-pane-header">
        <div className="remote-pane-title">
          {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
          <Terminal size={16} aria-hidden="true" />
          <strong>{paneTitle}</strong>
          {run ? <ScriptStatusBadge status={run.status} /> : null}
        </div>
        <div className="remote-pane-actions">
          {actions ? <div className="remote-inline-actions">{actions}</div> : null}
        </div>
      </header>

      {loading && !run ? (
        <div className="pane-unavailable">
          <p className="muted-note" role="status">正在读取脚本运行信息…</p>
        </div>
      ) : error || !run ? (
        <div className="pane-unavailable">
          <Notice tone="error">
            {error || '无法读取此脚本运行记录。'}
            <UIButton variant="ghost" size="sm" onClick={() => setReloadTick((n) => n + 1)}>重试</UIButton>
          </Notice>
        </div>
      ) : (
        <ScriptRunLogViewer
          api={api}
          run={run}
          active={active}
          onRunUpdated={(updated) => {
            setRun(updated)
            onRunLoadedRef.current?.(updated)
          }}
        />
      )}
    </section>
  )
}
