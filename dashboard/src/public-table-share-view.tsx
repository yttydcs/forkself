import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Globe, Lock, Radio } from 'lucide-react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import type { PublicTableShareOpenResult, TablePermissions, TablePresenceViewer, TableShare, TableSummary } from './table-contract'
import type { User } from './types'
import { BrandMark } from './brand-mark'
import { Button, Notice } from './ui'
import { EnsureToastProvider } from './toast'
import { errorMessage } from './use-platform'
import { DataTableView } from './data-table-view'
import type { PublicTableShareAdapter } from './data-table-view'
import { TablePresenceBar, useShareTableFocus } from './table-presence-bar'
import './session-sharing.css'
import './data-table.css'

const VISITOR_ID_KEY = 'aibuilder.publicShare.visitorId'
const VISITOR_NAME_KEY = 'aibuilder.publicShare.visitorName'
const SHARE_EXPIRED_NOTICE = '此表格分享链接已过期、被撤销或已达最大阅读次数，已停止数据同步。'

// Deduplicate React StrictMode double-open so maxViews is only decremented once.
const inFlightPublicTableOpens = new Map<string, Promise<PublicTableShareOpenResult>>()

function getOrCreateVisitorId(): string {
  try {
    const existing = window.localStorage.getItem(VISITOR_ID_KEY)?.trim()
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing
  } catch {
    // Ignore storage failures.
  }
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  const created = `v_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
  try {
    window.localStorage.setItem(VISITOR_ID_KEY, created)
  } catch {
    // Ignore storage failures.
  }
  return created
}

function getInitialVisitorName(visitorId: string, currentUser?: User): string {
  if (currentUser?.name?.trim()) return currentUser.name.trim()
  try {
    const saved = window.localStorage.getItem(VISITOR_NAME_KEY)?.trim()
    if (saved) return saved
  } catch {
    // Ignore storage failures.
  }
  return `访客 · ${visitorId.slice(-4).toUpperCase()}`
}

export function PublicTableShareView({
  api,
  shareToken,
  currentUser,
  onEnterWorkspace,
}: {
  api: PlatformApi
  shareToken: string
  currentUser?: User
  onEnterWorkspace: (tableId?: string) => void
}) {
  const [visitorId] = useState(getOrCreateVisitorId)
  const [visitorName, setVisitorName] = useState(() => getInitialVisitorName(visitorId, currentUser))
  const [shareFocus, setShareFocus] = useShareTableFocus()

  const [loading, setLoading] = useState(true)
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const [table, setTable] = useState<TableSummary | null>(null)
  const [share, setShare] = useState<TableShare | null>(null)
  const [permissions, setPermissions] = useState<TablePermissions | null>(null)
  const [viewToken, setViewToken] = useState<string | null>(null)
  const [viewers, setViewers] = useState<TablePresenceViewer[]>([])

  const presenceActionsRef = useRef<{
    rowLabelForId: (rowId: string) => string | undefined
    colLabelForId?: (colId: string) => string | undefined
    jumpToRow: (rowId: string) => void
    jumpToRowIndex?: (rowIndex: number) => void
  } | null>(null)

  const handleRegisterPresenceActions = useCallback(
    (
      actions: {
        rowLabelForId: (rowId: string) => string | undefined
        colLabelForId?: (colId: string) => string | undefined
        jumpToRow: (rowId: string) => void
        jumpToRowIndex?: (rowIndex: number) => void
      } | null,
    ) => {
      presenceActionsRef.current = actions
    },
    [],
  )

  const visitorNameRef = useRef(visitorName)
  visitorNameRef.current = visitorName

  useEffect(() => {
    if (currentUser?.name?.trim()) {
      setVisitorName(currentUser.name.trim())
    }
  }, [currentUser?.name])

  useEffect(() => {
    let active = true
    setLoading(true)
    setFatalError(null)
    setExpired(false)
    setViewers([])

    const dedupKey = `${api.origin}:${shareToken}:${visitorId}`
    let promise = inFlightPublicTableOpens.get(dedupKey)
    if (!promise) {
      promise = api.openPublicTableShare(shareToken, {
        visitorId,
        visitorName: visitorNameRef.current,
      })
      inFlightPublicTableOpens.set(dedupKey, promise)
      void promise.finally(() => {
        window.setTimeout(() => {
          if (inFlightPublicTableOpens.get(dedupKey) === promise) {
            inFlightPublicTableOpens.delete(dedupKey)
          }
        }, 120)
      })
    }

    void promise
      .then((res) => {
        if (!active) return
        setTable(res.table)
        setShare(res.share)
        setPermissions(res.permissions)
        setViewToken(res.viewToken)
      })
      .catch((caught) => {
        if (!active) return
        if (caught instanceof ApiError && (caught.status === 410 || caught.code === 'SHARE_EXPIRED')) {
          setExpired(true)
        }
        setFatalError(errorMessage(caught))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [api, shareToken, visitorId])

  function saveNickname(rawDraft: string) {
    const trimmed = rawDraft.trim().slice(0, 48)
    const next = trimmed || `访客 · ${visitorId.slice(-4).toUpperCase()}`
    visitorNameRef.current = next
    setVisitorName(next)
    try {
      window.localStorage.setItem(VISITOR_NAME_KEY, next)
    } catch {
      // Ignore storage failures.
    }
  }

  const handleExpired = useCallback(() => setExpired(true), [])

  const adapter = useMemo<PublicTableShareAdapter | undefined>(() => {
    if (!share || !viewToken) return undefined
    const isSnapshot = share.contentMode === 'snapshot'
    const canWrite = !expired && !isSnapshot && share.permission === 'write' && Boolean(permissions?.canWriteRows ?? true)
    return {
      shareToken,
      viewToken,
      visitorId,
      visitorName,
      isSnapshot,
      readOnly: !canWrite,
      onExpired: handleExpired,
      onViewersChange: setViewers,
      onRegisterPresenceActions: handleRegisterPresenceActions,
    }
  }, [share, viewToken, shareToken, visitorId, visitorName, expired, permissions, handleExpired, handleRegisterPresenceActions])

  const selfViewerId = `public:${visitorId}`
  const selfFallbackViewer = useMemo<TablePresenceViewer>(
    () => ({
      id: selfViewerId,
      name: currentUser?.name?.trim() || visitorName,
      seenAt: new Date().toISOString(),
    }),
    [selfViewerId, currentUser?.name, visitorName],
  )

  const selfRoleLabel = useMemo(() => {
    if (!share) return currentUser ? '已登录' : '访客'
    if (share.contentMode === 'snapshot') return '静态快照'
    if (share.permission === 'write') return currentUser ? '协同可写' : '访客 · 可写'
    return currentUser ? '只读' : '访客 · 只读'
  }, [share, currentUser])

  return (
    <EnsureToastProvider>
      <main className="public-share-shell" aria-label="公开分享数据表格">
        <header className="public-share-bar">
          <div className="public-table-share-header-inner">
            <div className="public-share-brand">
              <BrandMark size={24} />
              <strong>{table ? table.name : 'AI Builder'}</strong>
              {share ? (
                <span className="role-pill">
                  {expired ? (
                    <>
                      <Lock size={11} aria-hidden="true" />
                      <span>已失效</span>
                    </>
                  ) : share.contentMode === 'snapshot' ? (
                    <>
                      <Lock size={11} aria-hidden="true" />
                      <span>静态快照 · 固定顺序</span>
                    </>
                  ) : share.permission === 'write' ? (
                    <>
                      <Radio size={11} aria-hidden="true" />
                      <span>实时协同</span>
                    </>
                  ) : (
                    <>
                      <Globe size={11} aria-hidden="true" />
                      <span>实时只读</span>
                    </>
                  )}
                </span>
              ) : null}
            </div>

            <div className="public-share-bar-actions">
              <TablePresenceBar
                viewers={viewers}
                selfViewerId={selfViewerId}
                alwaysShowSelf
                selfUser={currentUser}
                selfFallbackViewer={selfFallbackViewer}
                selfRoleLabel={selfRoleLabel}
                showFocusToggle={Boolean(!expired && share?.contentMode !== 'snapshot')}
                visitorNicknameEditor={!currentUser ? { name: visitorName, onSave: saveNickname } : undefined}
                shareFocus={shareFocus}
                onShareFocusChange={setShareFocus}
                rowLabelForId={(rowId) => presenceActionsRef.current?.rowLabelForId(rowId)}
                colLabelForId={(colId) => presenceActionsRef.current?.colLabelForId?.(colId)}
                onJumpToRow={(rowId) => presenceActionsRef.current?.jumpToRow(rowId)}
                onJumpToRowIndex={(rowIndex) => presenceActionsRef.current?.jumpToRowIndex?.(rowIndex)}
              />
              {currentUser ? (
                <Button variant="quiet" size="sm" onClick={() => onEnterWorkspace(table?.id)}>
                  进入工作台查看
                  <ArrowRight size={13} />
                </Button>
              ) : null}
            </div>
          </div>
        </header>

        {expired && table ? (
          <div className="public-share-expired-banner">
            <Notice tone="warning">{SHARE_EXPIRED_NOTICE}</Notice>
          </div>
        ) : null}

        <div className="public-table-share-body">
          {loading ? (
            <div className="public-share-state">
              <div className="public-share-state-card" role="status">
                <h2>正在打开分享表格…</h2>
                <p>正在加载表格结构与数据记录。</p>
              </div>
            </div>
          ) : fatalError || !table || !share || !adapter ? (
            <div className="public-share-state">
              <div className="public-share-state-card" role="alert">
                <h2>无法访问此表格分享链接</h2>
                <p>{fatalError || '此分享链接无效、已过期或已达到最大阅读次数。'}</p>
                <Button variant="primary" size="sm" onClick={() => onEnterWorkspace(table?.id)}>
                  {currentUser ? '进入工作台查看' : '进入工作台'}
                </Button>
              </div>
            </div>
          ) : (
            <DataTableView
              api={api}
              table={table}
              permissions={permissions ?? undefined}
              active
              hideHeader
              hidePresenceBar
              publicShare={adapter}
            />
          )}
        </div>
      </main>
    </EnsureToastProvider>
  )
}
