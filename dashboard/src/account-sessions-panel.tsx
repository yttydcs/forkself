import { useEffect, useState } from 'react'
import { MonitorSmartphone, RefreshCw } from 'lucide-react'
import type { PlatformApi } from './api'
import type { BrowserSession } from './types'
import { Badge, Skeleton, UIButton } from '@/components/ui'
import { ConfirmDialog, Notice, Tooltip, time } from './ui'
import { errorMessage } from './use-platform'

function LoginTime({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {label}
      <time dateTime={value} title={new Date(value).toLocaleString('zh-CN')} className="tabular-nums">{time(value)}</time>
    </span>
  )
}

export function AccountSessionsPanel({ api }: { api: PlatformApi }) {
  const [sessions, setSessions] = useState<BrowserSession[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [target, setTarget] = useState<BrowserSession | null>(null)
  const [busy, setBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.browserSessions(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setSessions(items)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, revision])

  async function revoke() {
    if (!target || target.current || busy) return
    setBusy(true)
    setRevokeError(null)
    try {
      await api.revokeBrowserSession(target.id)
      setSessions((items) => items.filter((session) => session.id !== target.id))
      setTarget(null)
    } catch (caught) {
      setRevokeError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="grid min-w-0 gap-2.5" aria-label="登录设备">
      <header className="flex items-center justify-between px-0.5">
        <h2 className="m-0 inline-flex items-center gap-2 text-[13px] font-semibold">
          <MonitorSmartphone size={15} strokeWidth={1.75} aria-hidden="true" />登录设备
        </h2>
        <Tooltip content="刷新登录设备">
          <UIButton
            variant="ghost" size="icon-sm" aria-label="刷新登录设备"
            disabled={loading || Boolean(target)} onClick={() => setRevision((n) => n + 1)}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
          </UIButton>
        </Tooltip>
      </header>
      {error ? <Notice tone="error">{error}</Notice> : loading && !sessions.length ? (
        <Skeleton className="h-20 rounded-lg" aria-label="正在加载登录设备" />
      ) : (
        <ul className="account-group m-0 list-none p-0" aria-busy={loading}>
          {sessions.map((session) => (
            <li key={session.id} className="account-group-row">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <strong className="text-[13px] font-medium [overflow-wrap:anywhere]"><bdi>{session.deviceName}</bdi></strong>
                  {session.current ? <Badge>当前设备</Badge> : null}
                  {session.rememberMe ? <span className="text-xs text-muted-foreground">保持登录</span> : null}
                </div>
                {!session.current ? (
                  <UIButton
                    size="sm" disabled={loading || busy}
                    aria-label={`退出 ${session.deviceName}（${time(session.createdAt)} 登录）`}
                    onClick={() => { setTarget(session); setRevokeError(null) }}
                  >
                    远程退出
                  </UIButton>
                ) : null}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                <LoginTime label="登录" value={session.createdAt} />
                <LoginTime label="最近活跃" value={session.lastActiveAt} />
                <LoginTime label="到期" value={session.expiresAt} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {target ? (
        <ConfirmDialog
          title="退出此设备的登录？"
          description={<>将退出 <bdi>{target.deviceName}</bdi> 在 {time(target.createdAt)} 的这次登录。该浏览器需要重新登录，其他设备不受影响。</>}
          confirmLabel="确认退出" busy={busy} busyLabel="退出中…" error={revokeError}
          onCancel={() => { if (!busy) setTarget(null) }} onConfirm={revoke}
        />
      ) : null}
    </section>
  )
}
