import { useCallback, useEffect, useState } from 'react'
import {
  Bell,
  CheckCircle2,
  GitBranch,
  Inbox,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react'
import type { PlatformApi } from './api'
import type { EventTraceResponse } from './message-contract'
import {
  deliveryTargetKindLabels,
  eventDeliveryStatusLabels,
  interactionStatusLabels,
  interactionViaLabels,
} from './message-contract'
import { TargetIcon } from './messages-icons'
import { Button, Modal, Notice, time } from './ui'
import { errorMessage } from './use-platform'

type Props = {
  api: PlatformApi
  eventId: string | null
  eventSummary?: string
  onClose: () => void
  onSelectRoute?: (routeId: string) => void
}

const sendOpLabels: Record<'send' | 'update' | 'reply', string> = {
  send: '发送卡片/消息',
  update: '回写更新卡片',
  reply: '回复线程',
}

export function MessagesTraceDrawer({ api, eventId, eventSummary, onClose, onSelectRoute }: Props) {
  const [trace, setTrace] = useState<EventTraceResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadTrace = useCallback(
    async (id: string, signal?: AbortSignal) => {
      setLoading(true)
      setError(null)
      try {
        const res = await api.getMessageEventTrace(id, signal)
        if (!signal?.aborted) setTrace(res)
      } catch (caught) {
        if (!signal?.aborted) setError(errorMessage(caught))
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [api],
  )

  useEffect(() => {
    if (!eventId) return
    const controller = new AbortController()
    void loadTrace(eventId, controller.signal)
    return () => controller.abort()
  }, [eventId, loadTrace])

  if (!eventId) return null

  const uniqueRouteIds = [
    ...new Set((trace?.deliveries ?? []).map((d) => d.routeId).filter((id): id is string => Boolean(id))),
  ]

  return (
    <Modal title={`事件链路追踪 · ${eventSummary || eventId}`} wide close={onClose}>
      <div className="dialog-body msg-trace-body">
        <div className="msg-trace-topbar">
          <span className="muted-tag mono">Trace Root: {trace?.rootEventId || eventId}</span>
          <Button variant="quiet" size="sm" disabled={loading} onClick={() => void loadTrace(eventId)}>
            <RefreshCw size={13} />刷新链路
          </Button>
        </div>

        {error ? (
          <Notice tone="error">
            <span>链路追踪加载失败：{error}</span>
            <Button variant="quiet" size="sm" onClick={() => void loadTrace(eventId)}>重试</Button>
          </Notice>
        ) : null}

        {loading && !trace ? (
          <p className="muted-note" role="status">正在加载完整追踪链路…</p>
        ) : trace ? (
          <ol className="msg-trace-timeline" aria-label="事件追踪时间线">
            {/* Stage 1: Produced Events */}
            <li className="msg-trace-stage">
              <div className="msg-trace-stage-head">
                <span className="msg-trace-step-icon"><Bell size={14} aria-hidden="true" /></span>
                <strong>1. 产生事件（{trace.events.length}）</strong>
              </div>
              {trace.events.length > 0 ? (
                <div className="msg-trace-items">
                  {trace.events.map((ev) => (
                    <div key={ev.id} className="msg-trace-item">
                      <div className="msg-trace-item-head">
                        <strong>{ev.summary}</strong>
                        {ev.eventType ? <span className="muted-tag mono">{ev.eventType}</span> : null}
                        <span className="muted-tag">Hop {ev.hopCount}</span>
                        {ev.circuitBroken ? <span className="msg-status-badge msg-status-circuit">已熔断</span> : null}
                        {ev.createdAt ? <span className="muted-note">{time(ev.createdAt)}</span> : null}
                      </div>
                      <div className="msg-trace-item-sub">
                        <span className="mono">{ev.id}</span>
                        {ev.sourceName ? <span>来源：{ev.sourceName}</span> : null}
                        {ev.subjectKind && ev.subjectId ? <span>主体：{ev.subjectKind}:{ev.subjectId}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted-note">暂无事件节点。</p>
              )}
            </li>

            {/* Stage 2: Route Match */}
            <li className="msg-trace-stage">
              <div className="msg-trace-stage-head">
                <span className="msg-trace-step-icon"><GitBranch size={14} aria-hidden="true" /></span>
                <strong>2. 路由匹配（{uniqueRouteIds.length} 条路由 / {trace.deliveries.length} 次投递计划）</strong>
              </div>
              {uniqueRouteIds.length > 0 ? (
                <div className="msg-trace-chip-row">
                  {uniqueRouteIds.map((rid) => (
                    <Button
                      key={rid}
                      variant="quiet"
                      size="sm"
                      onClick={() => {
                        onSelectRoute?.(rid)
                        onClose()
                      }}
                    >
                      <GitBranch size={12} />{rid}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="muted-note">通过直连订阅或站内内置投递处理。</p>
              )}
            </li>

            {/* Stage 3: Deliveries */}
            <li className="msg-trace-stage">
              <div className="msg-trace-stage-head">
                <span className="msg-trace-step-icon"><Send size={14} aria-hidden="true" /></span>
                <strong>3. 投递各端（{trace.deliveries.length}）</strong>
              </div>
              {trace.deliveries.length > 0 ? (
                <div className="msg-trace-items">
                  {trace.deliveries.map((del) => (
                    <div key={del.id} className="msg-trace-item">
                      <div className="msg-trace-item-head">
                        <TargetIcon kind={del.targetKind} size={13} />
                        <strong>{del.targetName || del.targetId}</strong>
                        <span className="muted-tag">{deliveryTargetKindLabels[del.targetKind]}</span>
                        <span className={`msg-status-badge msg-status-${del.status}`}>
                          {eventDeliveryStatusLabels[del.status]}
                        </span>
                        {del.lane ? <span className="muted-tag">lane: {del.lane}</span> : null}
                        <span className="muted-tag">尝试 {del.attempts} 次</span>
                      </div>
                      {del.error ? <p className="msg-trace-error">{del.error}</p> : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted-note">无外部投递记录。</p>
              )}
            </li>

            {/* Stage 4: Interactions & Resolution */}
            <li className="msg-trace-stage">
              <div className="msg-trace-stage-head">
                <span className="msg-trace-step-icon"><Inbox size={14} aria-hidden="true" /></span>
                <strong>4. 审批 / 交互答复（{trace.interactions.length}）</strong>
              </div>
              {trace.interactions.length > 0 ? (
                <div className="msg-trace-items">
                  {trace.interactions.map((intr) => {
                    const chosenOpt = intr.resolution
                      ? intr.options.find((o) => o.id === intr.resolution?.optionId)?.name || intr.resolution.optionId
                      : null
                    return (
                      <div key={intr.id} className="msg-trace-item">
                        <div className="msg-trace-item-head">
                          <strong>{intr.title}</strong>
                          <span className={`msg-status-badge msg-status-${intr.status === 'resolved' ? 'succeeded' : intr.status === 'open' ? 'pending' : 'skipped'}`}>
                            {interactionStatusLabels[intr.status]}
                          </span>
                        </div>
                        {intr.resolution ? (
                          <div className="msg-trace-item-sub">
                            <CheckCircle2 size={13} aria-hidden="true" />
                            <span>
                              已由 {intr.resolution.actorName || intr.resolution.actorUserId || '系统'} 通过{' '}
                              {interactionViaLabels[intr.resolution.via] ?? intr.resolution.via} 选择「{chosenOpt}」
                              {intr.resolution.resolvedAt ? ` · ${time(intr.resolution.resolvedAt)}` : ''}
                            </span>
                          </div>
                        ) : (
                          <p className="muted-note">等待响应…</p>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="muted-note">此事件未产生交互审批项。</p>
              )}
            </li>

            {/* Stage 5: Channel Card Sends & Updates */}
            <li className="msg-trace-stage">
              <div className="msg-trace-stage-head">
                <span className="msg-trace-step-icon"><CheckCircle2 size={14} aria-hidden="true" /></span>
                <strong>5. 外部消息与卡片回写（{trace.sends.length}）</strong>
              </div>
              {trace.sends.length > 0 ? (
                <div className="msg-trace-items">
                  {trace.sends.map((send) => (
                    <div key={send.id} className="msg-trace-item">
                      <div className="msg-trace-item-head">
                        {send.status === 'succeeded' ? <CheckCircle2 size={13} aria-hidden="true" /> : <XCircle size={13} aria-hidden="true" />}
                        <strong>{send.channelName || send.channelId}</strong>
                        <span className="role-pill">{sendOpLabels[send.op]}</span>
                        <span className="muted-tag">v{send.contentVersion}</span>
                        <span className={`msg-status-badge msg-status-${send.status}`}>
                          {send.status === 'succeeded' ? '成功' : '失败'}
                        </span>
                        {send.createdAt ? <span className="muted-note">{time(send.createdAt)}</span> : null}
                      </div>
                      {send.providerMessageId ? (
                        <div className="msg-trace-item-sub">
                          <span className="mono">外部消息 ID: {send.providerMessageId}</span>
                        </div>
                      ) : null}
                      {send.lastError ? <p className="msg-trace-error">{send.lastError}</p> : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted-note">暂无外部渠道卡片发送或回写记录。</p>
              )}
            </li>
          </ol>
        ) : null}
      </div>
    </Modal>
  )
}
