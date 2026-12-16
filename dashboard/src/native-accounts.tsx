import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { LoaderCircle, Monitor, RefreshCw, X } from 'lucide-react'
import type { PlatformApi } from './api'
import { parseNativeAccountInspection } from './native-account-contract'
import type { NativeAccount } from './native-account-contract'
import type { Harness, Machine, Operation } from './types'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { Button, Notice } from './ui'
import { errorMessage } from './use-platform'
import './native-accounts.css'

type Row = { key: string; environment: string; machine: Machine; harness: Harness; cwd?: string; blocked?: string }
type Snapshot = { account: NativeAccount; warnings: string[] }
type Entry = { generation: number; environment: string; phase: 'pending' | 'ready' | 'error' | 'cancelled' | 'unsupported'; snapshot?: Snapshot; message?: string; warnings?: string[] }
type Run = { api: PlatformApi; identity: string; userId: string; row: Row; generation: number; controller: AbortController; operationId?: string; cancelStarted: boolean }

const loginNames: Record<NativeAccount['status'], string> = { authenticated: '已登录', signed_out: '未登录', not_required: '无需登录', unavailable: '登录状态未知' }
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
const percentFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
function localTime(value: string) { return dateFormat.format(new Date(value)) }
function percent(value: number) { return value > 0 && value < .01 ? '<0.01' : percentFormat.format(value) }
function quotaWindow(minutes: number) { return minutes % 1440 === 0 ? `${minutes / 1440} 天窗口` : minutes % 60 === 0 ? `${minutes / 60} 小时窗口` : `${minutes} 分钟窗口` }
function authName(value: string) { return /^api[_-]?key$/i.test(value) ? 'API Key' : /^chatgpt$/i.test(value) ? 'ChatGPT' : value }
function validRoot(root: string) { return root.length <= 4096 && !root.includes('\0') && !root.includes('\r') && !root.includes('\n') && /^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(root) }

function accountRows(machines: readonly Machine[], userId?: string): Row[] {
  return machines.filter(machine => userId && machine.ownerId === userId).flatMap(machine => machine.harnesses.map(harness => {
    const cwd = machine.roots.find(validRoot)
    const blocked = machine.revoked
      ? '设备已撤销，请重新接入。'
      : !machine.online
        ? '设备离线，连接后可读取。'
        : !harness.available
          ? harness.reason || '当前不可用。'
          : harness.protocol !== 'codex-app-server'
            ? '暂不支持账号读取。'
            : harness.capabilities.inspect !== true
              ? '当前设备端版本过低，请更新后重试。'
              : !cwd
                ? '请先在设备设置中添加工作目录。'
                : undefined
    return { key: JSON.stringify([machine.id, harness.id]), environment: JSON.stringify([machine.instanceId, machine.online, machine.revoked, cwd, harness.protocol, harness.available, harness.capabilities.inspect]), machine, harness, cwd, blocked }
  }))
}

export function NativeAccountsPanel({ api, machines, active }: { api: PlatformApi; machines: readonly Machine[]; active: boolean }) {
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const boundary = useSyncExternalStore(api.subscribeAccountBoundary, () => api.accountBoundary)
  const permitted = Boolean(api.currentUser && !api.hasLegacyCredential && api.accountVerified && boundary.status === 'ready')
  const rows = accountRows(machines, api.currentUser?.id)
  const publicRows = rows.filter(row => row.harness.protocol === 'codex-app-server')
  const otherRows = rows.filter(row => row.harness.protocol !== 'codex-app-server')
  const rowSignature = JSON.stringify(rows.map(row => [row.key, row.environment]))
  const [stored, setStored] = useState<{ api: PlatformApi; identity: string; entries: Record<string, Entry> }>({ api, identity, entries: {} })
  const entries = stored.api === api && stored.identity === identity ? stored.entries : {}
  const mounted = useRef(false)
  const generation = useRef(0)
  const runs = useRef(new Map<string, Run>())
  const context = useRef({ api, identity, active, permitted, rows })
  context.current = { api, identity, active, permitted, rows }

  function sameActor(run: Run) {
    return context.current.api === run.api && run.api.identityKey === run.identity && run.api.currentUser?.id === run.userId && run.api.accountVerified && !run.api.hasLegacyCredential
  }
  function current(run: Run) {
    return mounted.current && sameActor(run) && context.current.active && context.current.permitted && !run.controller.signal.aborted && runs.current.get(run.row.key) === run && context.current.rows.some(row => row.key === run.row.key && row.environment === run.row.environment && !row.blocked)
  }
  function update(run: Run, apply: (entry: Entry) => Entry) {
    if (!mounted.current || !sameActor(run)) return
    setStored(previous => {
      const entry = previous.api === run.api && previous.identity === run.identity ? previous.entries[run.row.key] : undefined
      if (!entry || entry.generation !== run.generation) return previous
      return { api: run.api, identity: run.identity, entries: { ...previous.entries, [run.row.key]: apply(entry) } }
    })
  }
  function cancelOperation(run: Run) {
    // Only IDs returned by this component's own submission can be cancelled.
    // Rechecking the actor also keeps a late cancellation away from a new login.
    if (!run.operationId || run.cancelStarted || !sameActor(run)) return
    run.cancelStarted = true
    void run.api.cancelInspection(run.operationId).then(cancelled => update(run, entry => entry.phase === 'cancelled' ? { ...entry, message: cancelled ? '已取消读取。' : '已停止等待，操作可能已结束。' } : entry))
      .catch(caught => update(run, entry => ({ ...entry, message: `无法确认取消状态：${errorMessage(caught)}` })))
  }
  function stop(run: Run) {
    run.controller.abort()
    if (runs.current.get(run.row.key) === run) runs.current.delete(run.row.key)
    update(run, entry => ({ ...entry, phase: 'cancelled', message: '已停止等待。' }))
    cancelOperation(run)
  }

  useEffect(() => {
    mounted.current = true
    const pending = runs.current
    return () => { mounted.current = false; for (const run of [...pending.values()]) stop(run) }
    // Cleanup uses live refs; no request is started by mounting this panel.
  }, [api])
  useEffect(() => {
    for (const run of [...runs.current.values()]) if (!current(run)) stop(run)
    if (stored.api !== api || stored.identity !== identity) setStored({ api, identity, entries: {} })
    else setStored(previous => {
      const owned = new Set(context.current.rows.map(row => row.key))
      const retained = Object.entries(previous.entries).filter(([key]) => owned.has(key))
      return retained.length === Object.keys(previous.entries).length ? previous : { ...previous, entries: Object.fromEntries(retained) }
    })
    // Requests are tied to environment fingerprints, rather than array identity.
  }, [api, active, identity, permitted, rowSignature, stored.api, stored.identity])

  async function refresh(row: Row) {
    if (!active || !permitted || row.blocked || !row.cwd || runs.current.has(row.key)) return
    const run: Run = { api, identity, userId: api.currentUser!.id, row, generation: ++generation.current, controller: new AbortController(), cancelStarted: false }
    runs.current.set(row.key, run)
    setStored(previous => {
      const previousEntries = previous.api === api && previous.identity === identity ? previous.entries : {}
      return { api, identity, entries: { ...previousEntries, [row.key]: { ...(previousEntries[row.key] ?? {}), generation: run.generation, environment: row.environment, phase: 'pending', message: undefined } } }
    })
    try {
      const result = await api.inspectAndWait(row.machine.id, row.harness.id, { kind: 'account', cwd: row.cwd }, {
        signal: run.controller.signal,
        onCreated: (operation: Operation) => {
          if (operation.machineId !== row.machine.id || operation.harnessId !== row.harness.id || operation.kind !== 'account' || operation.projectId !== undefined) throw new Error('操作与所选设备不一致。')
          if (operation.status === 'pending') run.operationId = operation.id
          if (!current(run) && run.controller.signal.aborted) cancelOperation(run)
        },
      })
      if (!current(run)) return
      if (result.kind !== 'account') throw new Error('设备返回格式异常，请更新设备端后重试。')
      const account = parseNativeAccountInspection(result)
      if (!account) update(run, entry => ({ ...entry, phase: 'unsupported', warnings: result.warnings, message: '未检测到可用的原生账号信息。' }))
      else update(run, entry => ({ ...entry, phase: 'ready', snapshot: { account, warnings: result.warnings ?? [] }, warnings: undefined, message: undefined }))
    } catch (caught) {
      if (current(run)) {
        update(run, entry => ({ ...entry, phase: 'error', message: `读取失败：${errorMessage(caught)}` }))
        cancelOperation(run)
      }
    } finally { if (runs.current.get(row.key) === run) runs.current.delete(row.key) }
  }

  function refreshAll() {
    for (const row of publicRows) {
      if (!row.blocked && !runs.current.has(row.key)) void refresh(row)
    }
  }

  if (!active) return null
  const canRefreshAll = permitted && publicRows.some(row => !row.blocked && !(entries[row.key]?.phase === 'pending' && runs.current.has(row.key)))
  return <section className="native-accounts" aria-label="原生账号">
    <header className="native-accounts-heading">
      <h3>原生账号</h3>
      <span>从在线设备手动读取</span>
      {permitted && publicRows.length ? (
        <Button variant="quiet" size="sm" disabled={!canRefreshAll} onClick={refreshAll}>
          <RefreshCw size={14} />刷新全部
        </Button>
      ) : null}
    </header>
    {!permitted ? <p className="native-account-empty" role="status">请使用个人账户登录后读取。</p> : !rows.length ? <p className="native-account-empty">暂无可用设备。</p> : <><div className="native-account-list">{!publicRows.length ? <p className="native-account-empty">当前设备暂不支持读取原生账号。</p> : null}{publicRows.map(row => {
      const entry = entries[row.key], snapshot = entry?.snapshot, account = snapshot?.account
      const pending = entry?.phase === 'pending' && runs.current.has(row.key)
      const stale = Boolean(account && (entry.phase !== 'ready' || entry.environment !== row.environment || row.blocked))
      const status = row.machine.revoked ? '已撤销' : !row.machine.online ? '离线' : row.blocked ? '不支持读取' : pending ? '正在读取' : entry?.phase === 'error' ? '读取失败' : entry?.phase === 'cancelled' ? '已停止等待' : entry?.phase === 'unsupported' ? '不支持读取' : stale ? '待刷新' : account ? loginNames[account.status] : '尚未读取'
      const displayHarness = harnessLabel(row.harness, row.machine.harnesses)
      const name = `${row.machine.name} · ${displayHarness}`
      const warnings = entry?.warnings ?? snapshot?.warnings ?? []
      return <article className={`native-account-row${stale ? ' native-account-stale' : ''}`} key={row.key} aria-label={name}>
        <div className="native-account-main">
          <HarnessIcon harness={row.harness} size={19} />
          <div className="native-account-identity"><strong>{displayHarness}</strong><span><Monitor size={12} aria-hidden="true" />{row.machine.name}</span></div>
          <span className="native-account-status" role="status">{pending ? <LoaderCircle size={13} className="native-account-spinner" aria-hidden="true" /> : null}{status}</span>
          {pending ? <Button variant="quiet" size="sm" className="native-account-action" aria-label={`停止读取 ${name}`} title="停止等待并取消本次读取" onClick={() => { const run = runs.current.get(row.key); if (run) stop(run) }}><X size={15} /></Button> : <Button variant="quiet" size="sm" className="native-account-action" disabled={Boolean(row.blocked)} aria-label={`刷新原生账号 ${name}`} title={row.blocked || '读取此设备上的原生账号与额度'} onClick={() => void refresh(row)}><RefreshCw size={15} /></Button>}
        </div>
        {account ? <div className="native-account-details">
          {stale ? <p className="native-account-stale-label">上次结果 · 待刷新</p> : null}
          <p className="native-account-login">{account.email || loginNames[account.status]}{account.plan ? <span>{account.plan}</span> : null}</p>
          {account.quotaStatus === 'available' ? <div className="native-account-quotas">{account.quotas.map(quota => {
            const remaining = 100 - quota.usedPercent
            const windowLabel = quotaWindow(quota.windowMinutes)
            return <div className="native-account-quota" key={quota.id}>
              <div className="native-account-quota-label"><span>{quota.name || quota.id} · {windowLabel}</span><strong>剩余 {percent(remaining)}%</strong></div>
              <div className="native-account-meter" role="meter" aria-label={`${name} ${quota.name || quota.id} 剩余额度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining} aria-valuetext={`${stale ? '上次结果，' : ''}剩余 ${percent(remaining)}%，${windowLabel}`}><span style={{ width: `${remaining}%` }} /></div>
              <p>重置于 <time dateTime={quota.resetsAt}>{localTime(quota.resetsAt)}</time></p>
            </div>
          })}</div> : <p className="native-account-note">{account.quotaStatus === 'unavailable' ? '额度暂不可用' : '订阅额度不适用'}</p>}
          <p className="native-account-source">来源：{row.machine.name} · {displayHarness}<span>读取于 <time dateTime={account.checkedAt}>{localTime(account.checkedAt)}</time></span></p>
        </div> : null}
        {row.blocked ? <p className="native-account-note">{row.blocked}</p> : null}
        {entry?.message ? (
          entry.phase === 'error'
            ? <Notice tone="error">{entry.message}</Notice>
            : <p className="native-account-note" role="status">{entry.message}</p>
        ) : null}
        {warnings.length || account?.authType ? <details className="native-account-warnings"><summary>读取说明</summary>{account?.authType ? <p>认证方式：{authName(account.authType)}</p> : null}{warnings.length ? <ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul> : null}</details> : null}
      </article>
    })}</div>{otherRows.length ? <details className="native-account-other"><summary>其他 Harness（{otherRows.length}）</summary><p>以下 Harness 暂不支持读取原生账号。</p><ul>{otherRows.map(row => <li key={row.key}>{row.machine.name} / {harnessLabel(row.harness, row.machine.harnesses)}</li>)}</ul></details> : null}</>}
  </section>
}
