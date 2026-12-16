import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { ArrowUpRight, Check, ChevronDown, Copy, Folder, Unplug } from 'lucide-react'
import { PlatformApi } from './api'
import type { Harness, Machine, Session } from './types'
import { routineProbeReason } from './composer-helpers'
import { FormField } from './form-controls'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, time } from './ui'
import { isLiveSession } from './session-state'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { ClusterMachineForm } from './cluster-machine-modal'
import { K8sNodeForm } from './k8s-node-modal'

export type EnrollModalMode = 'node' | 'k8s-node' | 'cluster'

type ConnectionDialogProps = {
  current: PlatformApi | null
  close: () => void
  onConnect: (api: PlatformApi) => void | Promise<void>
  onDisconnect?: () => void
  hideAdminTokenPlaceholder?: boolean
}

export function ConnectionDialog(props: ConnectionDialogProps) {
  return (
    <EnsureToastProvider>
      <ConnectionDialogInner {...props} />
    </EnsureToastProvider>
  )
}

function ConnectionDialogInner({
  current,
  close,
  onConnect,
  onDisconnect,
  hideAdminTokenPlaceholder = true,
}: ConnectionDialogProps) {
  const toast = useToast()
  const originId = useId()
  const tokenId = useId()
  const [origin, setOrigin] = useState(current?.origin ?? (import.meta.env.VITE_CONTROLLER_URL?.trim() || window.location.origin))
  const [token, setToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    setError(null)
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    try {
      const next = new PlatformApi(origin, token)
      await Promise.all([next.machines(abort.signal), next.sessions(abort.signal)])
      if (!abort.signal.aborted) {
        await onConnect(next)
        toast.success('已连接工作台')
      }
    } catch (caught) {
      if (!abort.signal.aborted) setError(errorMessage(caught))
    } finally {
      if (controller.current === abort) setPending(false)
    }
  }

  return (
    <>
      <Modal
        title="高级连接设置"
        close={() => {
          if (!pending && !confirmDisconnect) close()
        }}
        preventClose={pending || confirmDisconnect}
      >
        <form onSubmit={(event) => void submit(event)} className="dialog-body">
          <p className="form-description">直连指定控制中心。管理令牌仅保留在当前页面内存中，刷新页面后需重新输入。</p>
          <FormField label="Controller 地址" htmlFor={originId} required>
            <input
              id={originId}
              autoFocus
              name="controller"
              type="url"
              autoComplete="url"
              value={origin}
              onChange={(event) => setOrigin(event.target.value)}
              required
              disabled={pending}
              placeholder="https://agents.example.com"
            />
          </FormField>
          <FormField label="管理令牌" htmlFor={tokenId} required>
            <input
              id={tokenId}
              name="token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              required
              disabled={pending}
              placeholder={hideAdminTokenPlaceholder ? '输入管理令牌' : 'AI_BUILDER_ADMIN_TOKEN'}
            />
          </FormField>
          {error ? <Notice tone="error">{error}</Notice> : null}
          <div className="dialog-actions">
            {current && onDisconnect ? (
              <Button
                variant="quiet"
                className="dialog-actions-start"
                disabled={pending}
                onClick={() => setConfirmDisconnect(true)}
              >
                <Unplug size={15} />断开连接
              </Button>
            ) : null}
            <Button variant="quiet" disabled={pending} onClick={close}>取消</Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? '正在验证…' : '连接工作台'}
              <ArrowUpRight size={15} />
            </Button>
          </div>
        </form>
      </Modal>
      {confirmDisconnect && current && onDisconnect ? (
        <ConfirmDialog
          title="断开直连连接？"
          description="断开后将清除当前页面内存中的管理令牌，并返回登录入口。"
          confirmLabel="确认断开"
          variant="danger"
          onCancel={() => setConfirmDisconnect(false)}
          onConfirm={() => {
            setConfirmDisconnect(false)
            onDisconnect()
          }}
        />
      ) : null}
    </>
  )
}

export function EnrollmentDialog(props: {
  api: PlatformApi
  close: () => void
  initialMode?: EnrollModalMode
  onClusterCreated?: (machine: Machine) => void
}) {
  return (
    <EnsureToastProvider>
      <EnrollmentDialogInner {...props} />
    </EnsureToastProvider>
  )
}

function EnrollmentDialogInner({
  api,
  close,
  initialMode = 'node',
  onClusterCreated,
}: {
  api: PlatformApi
  close: () => void
  initialMode?: EnrollModalMode
  onClusterCreated?: (machine: Machine) => void
}) {
  const toast = useToast()
  const nameId = useId()
  const tokenFieldId = useId()
  const originFieldId = useId()
  const osTabBaseId = useId()
  const osTabRefs = useRef<(HTMLButtonElement | null)[]>([])

  const [mode, setMode] = useState<EnrollModalMode>(initialMode)
  const [name, setName] = useState('')
  const [result, setResult] = useState<{ enrollmentToken: string; expiresAt: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [clusterBusy, setClusterBusy] = useState(false)
  const [clusterDirty, setClusterDirty] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [copiedKey, setCopiedKey] = useState<'token' | 'origin' | 'config' | 'startup' | null>(null)
  const [os, setOs] = useState<'windows' | 'linux'>('windows')

  const isHTTPOrigin = (() => {
    try {
      return new URL(api.origin).protocol === 'http:'
    } catch {
      return false
    }
  })()

  const config = JSON.stringify(
    {
      controllerUrl: api.origin,
      allowInsecureHTTP: false,
      name: name.trim(),
      roots: [os === 'windows' ? 'C:\\Projects' : '/home/you/projects'],
      capacity: 2,
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', command: 'codex', args: ['app-server'] }],
    },
    null,
    2,
  )

  const startup = os === 'windows'
    ? '$env:AI_BUILDER_NODE_CONFIG = "C:\\AIBuilder\\node.json"\n$env:AI_BUILDER_NODE_STATE = "C:\\AIBuilder\\node-state.json"\n$env:AI_BUILDER_ENROLLMENT_TOKEN = Read-Host "粘贴一次性接入令牌"\n.\\ai-builder-node.exe'
    : 'export AI_BUILDER_NODE_CONFIG="$HOME/.config/ai-builder/node.json"\nexport AI_BUILDER_NODE_STATE="$HOME/.local/state/ai-builder/node-state.json"\nread -rsp "粘贴一次性接入令牌: " AI_BUILDER_ENROLLMENT_TOKEN\nexport AI_BUILDER_ENROLLMENT_TOKEN\n./ai-builder-node'

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    setPending(true)
    setError(null)
    try {
      setResult(await api.enroll(name.trim()))
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setPending(false)
    }
  }

  async function copyText(key: 'token' | 'origin' | 'config' | 'startup', text: string, successText: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success(successText)
    } catch {
      toast.error('剪贴板不可用，请手动选择并复制')
    }
  }

  const osOptions: Array<{ id: 'windows' | 'linux'; label: string }> = [
    { id: 'windows', label: 'Windows' },
    { id: 'linux', label: 'Linux' },
  ]

  function handleOsKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const nextIndex =
      event.key === 'ArrowRight'
        ? (index + 1) % osOptions.length
        : event.key === 'ArrowLeft'
          ? (index + osOptions.length - 1) % osOptions.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? osOptions.length - 1
              : -1
    if (nextIndex < 0) return
    event.preventDefault()
    setOs(osOptions[nextIndex].id)
    osTabRefs.current[nextIndex]?.focus()
  }

  const modalBusy = pending || clusterBusy

  function requestClose() {
    if (modalBusy) return
    if ((mode === 'cluster' || mode === 'k8s-node') && clusterDirty) {
      setDiscardOpen(true)
      return
    }
    close()
  }

  const dialogTitle = mode === 'cluster'
    ? '创建 K8s 弹性计划'
    : mode === 'k8s-node'
      ? '创建 K8s 常用节点'
      : '接入一台机器'

  return (
    <>
      <Modal
        title={dialogTitle}
        close={requestClose}
        wide
        preventClose={modalBusy}
      >
        {!result ? (
          <div className="enrollment-mode-bar">
            <div className="account-section-switch" role="tablist" aria-label="添加设备方式">
              <button
                type="button"
                role="tab"
                className="account-section-tab"
                aria-selected={mode === 'node'}
                disabled={modalBusy}
                onClick={() => { setClusterDirty(false); setMode('node') }}
              >
                接入物理 / 虚拟机
              </button>
              <button
                type="button"
                role="tab"
                className="account-section-tab"
                aria-selected={mode === 'k8s-node'}
                disabled={modalBusy}
                onClick={() => { setClusterDirty(false); setMode('k8s-node') }}
              >
                创建 K8s 常用节点
              </button>
              <button
                type="button"
                role="tab"
                className="account-section-tab"
                aria-selected={mode === 'cluster'}
                disabled={modalBusy}
                onClick={() => { setClusterDirty(false); setMode('cluster') }}
              >
                创建 K8s 弹性计划
              </button>
            </div>
          </div>
        ) : null}
        {mode === 'k8s-node' ? (
          <K8sNodeForm
            api={api}
            mode="create"
            onSaved={(machine) => {
              onClusterCreated?.(machine)
              close()
            }}
            onCancel={requestClose}
            onDirtyChange={setClusterDirty}
            onBusyChange={setClusterBusy}
          />
        ) : mode === 'cluster' ? (
          <ClusterMachineForm
            api={api}
            mode="create"
            onSaved={(machine) => {
              onClusterCreated?.(machine)
              close()
            }}
            onCancel={requestClose}
            onDirtyChange={setClusterDirty}
            onBusyChange={setClusterBusy}
          />
        ) : (
        <form className="dialog-body" onSubmit={(event) => void submit(event)}>
        {!result ? (
          <>
            <p className="form-description">在需要纳管的 Windows 或 Linux 机器上运行 Node 并连接控制中心。</p>
            <FormField label="机器名称" htmlFor={nameId} required>
              <input
                id={nameId}
                autoFocus
                name="machineName"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={120}
                disabled={pending}
                placeholder="例如：开发电脑 / Linux 工作站"
              />
            </FormField>
            <div className="setup-steps">
              <div><span>01</span><p>在目标机器安装 Node 与所需 Harness，并完成本地登录。</p></div>
              <div><span>02</span><p>生成一次性接入令牌并保存配置文件。</p></div>
              <div><span>03</span><p>启动 Node 完成登记，机器上线后会自动出现在工作台。</p></div>
            </div>
          </>
        ) : (
          <>
            <div className="success-line"><Check size={18} aria-hidden="true" />一次性接入令牌已生成</div>
            <p className="form-description">有效期至 {time(result.expiresAt)}，首次登记后失效；关闭窗口后不再显示。</p>
            <FormField label="接入令牌" htmlFor={tokenFieldId}>
              <div className="token-field">
                <input
                  id={tokenFieldId}
                  readOnly
                  value={result.enrollmentToken}
                  aria-label="一次性接入令牌"
                  autoComplete="off"
                />
                <Button aria-label="复制接入令牌" onClick={() => void copyText('token', result.enrollmentToken, '已复制接入令牌')}>
                  {copiedKey === 'token' ? <Check size={16} /> : <Copy size={16} />}
                </Button>
              </div>
            </FormField>
            <FormField label="Controller 地址" htmlFor={originFieldId}>
              <div className="token-field">
                <input
                  id={originFieldId}
                  readOnly
                  value={api.origin}
                  aria-label="Controller 地址"
                />
                <Button aria-label="复制 Controller 地址" onClick={() => void copyText('origin', api.origin, '已复制 Controller 地址')}>
                  {copiedKey === 'origin' ? <Check size={16} /> : <Copy size={16} />}
                </Button>
              </div>
            </FormField>
            <div className="enrollment-guide">
              <div className="os-tabs" role="tablist" aria-label="目标系统">
                {osOptions.map((option, index) => (
                  <button
                    key={option.id}
                    ref={(el) => { osTabRefs.current[index] = el }}
                    id={`${osTabBaseId}-${option.id}`}
                    type="button"
                    role="tab"
                    aria-selected={os === option.id}
                    aria-controls={`${osTabBaseId}-panel`}
                    tabIndex={os === option.id ? 0 : -1}
                    className={`button ${os === option.id ? 'button-primary' : 'button-quiet'}`}
                    onClick={() => setOs(option.id)}
                    onKeyDown={(event) => handleOsKeyDown(event, index)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div
                id={`${osTabBaseId}-panel`}
                role="tabpanel"
                aria-labelledby={`${osTabBaseId}-${os}`}
                className="enrollment-guide"
              >
                <div className="management-section-head">
                  <span className="field-hint">保存为 node.json（按实际工作目录与 Harness 路径调整）：</span>
                  <Button
                    size="sm"
                    variant="quiet"
                    aria-label="复制 node.json 配置"
                    onClick={() => void copyText('config', config, '已复制 node.json 配置')}
                  >
                    {copiedKey === 'config' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedKey === 'config' ? '已复制' : '复制配置'}
                  </Button>
                </div>
                <pre>{config}</pre>
                {isHTTPOrigin ? (
                  <p className="field-hint">当前控制中心使用 HTTP；若仅在可信内网使用，请在节点配置中手动将 allowInsecureHTTP 设为 true。</p>
                ) : null}
                <div className="management-section-head">
                  <span className="field-hint">
                    {os === 'windows' ? '在 PowerShell 中启动 Node：' : '在终端中启动 Node：'}
                  </span>
                  <Button
                    size="sm"
                    variant="quiet"
                    aria-label="复制启动命令"
                    onClick={() => void copyText('startup', startup, '已复制启动命令')}
                  >
                    {copiedKey === 'startup' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedKey === 'startup' ? '已复制' : '复制命令'}
                  </Button>
                </div>
                <pre>{startup}</pre>
                <p className="field-hint">首次登记完成后，后续重启继续使用同一个状态文件即可，无需重复传入接入令牌。</p>
              </div>
            </div>
          </>
        )}
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="dialog-actions">
          {!result ? (
            <>
              <Button variant="quiet" disabled={pending} onClick={requestClose}>取消</Button>
              <Button type="submit" variant="primary" disabled={pending || !name.trim()}>
                {pending ? '正在生成…' : '生成接入令牌'}
                <ArrowUpRight size={15} />
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={close}>完成</Button>
          )}
        </div>
      </form>
        )}
      </Modal>
      <DiscardConfirmDialog
        open={discardOpen}
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false)
          close()
        }}
      />
    </>
  )
}

type MachineDialogProps = {
  machine: Machine
  sessions: Session[]
  canManage?: boolean
  close: () => void
  revoke: () => void | Promise<void>
  busy: boolean
}

export function MachineDialog(props: MachineDialogProps) {
  return (
    <EnsureToastProvider>
      <MachineDialogInner {...props} />
    </EnsureToastProvider>
  )
}

function MachineDialogInner({ machine, sessions, canManage = true, close, revoke, busy }: MachineDialogProps) {
  const toast = useToast()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [localBusy, setLocalBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const activeMachineIdRef = useRef(machine.id)
  activeMachineIdRef.current = machine.id

  useEffect(() => {
    setConfirmOpen(false)
    setLocalBusy(false)
    setRevokeError(null)
  }, [machine.id])

  const effectiveBusy = busy || localBusy

  async function handleConfirmRevoke() {
    const targetMachineId = machine.id
    const targetMachineName = machine.name
    setLocalBusy(true)
    setRevokeError(null)
    try {
      await revoke()
      if (activeMachineIdRef.current !== targetMachineId) return
      setConfirmOpen(false)
      toast.success(`已撤销机器「${targetMachineName}」`)
    } catch (caught) {
      if (activeMachineIdRef.current === targetMachineId) {
        setRevokeError(errorMessage(caught))
      }
    } finally {
      if (activeMachineIdRef.current === targetMachineId) {
        setLocalBusy(false)
      }
    }
  }

  return (
    <>
      <Modal
        title={machine.name}
        close={() => {
          if (!effectiveBusy && !confirmOpen) close()
        }}
        wide
        preventClose={effectiveBusy || confirmOpen}
      >
        <div className="dialog-body">
          <dl className="metadata">
            <div><dt>机器</dt><dd>{machine.os} / {machine.arch}</dd></div>
            <div><dt>连接状态</dt><dd>{machine.revoked ? '已撤销' : machine.online ? '在线' : '离线'}</dd></div>
            <div><dt>Node 版本</dt><dd>{machine.version}</dd></div>
            <div><dt>最后心跳</dt><dd>{time(machine.lastSeen)}</dd></div>
            <div>
              <dt>会话容量</dt>
              <dd>{sessions.filter((session) => session.machineId === machine.id && isLiveSession(session)).length} / {machine.capacity}</dd>
            </div>
            <div><dt>机器 ID</dt><dd className="mono">{machine.id}</dd></div>
          </dl>
          <h3 className="subheading">允许的工作目录</h3>
          <div className="root-list">
            {machine.roots.map((root) => <div className="mono" key={root}><Folder size={15} />{root}</div>)}
          </div>
          <h3 className="subheading">Harness</h3>
          <div className="harness-list">
            {machine.harnesses.filter((harness) => harness.available).length ? (
              machine.harnesses
                .filter((harness) => harness.available)
                .map((harness) => <HarnessRow key={harness.id} harness={harness} siblings={machine.harnesses} />)
            ) : (
              <p className="muted-note">当前设备暂未检测到已安装的 Harness。</p>
            )}
          </div>
          <div className="dialog-actions">
            {canManage && !machine.revoked ? (
              <Button
                variant="quiet"
                className="dialog-actions-start"
                disabled={effectiveBusy}
                onClick={() => {
                  setRevokeError(null)
                  setConfirmOpen(true)
                }}
              >
                <Unplug size={15} />撤销机器访问
              </Button>
            ) : null}
            <Button variant="primary" disabled={effectiveBusy} onClick={close}>关闭</Button>
          </div>
        </div>
      </Modal>
      {confirmOpen ? (
        <ConfirmDialog
          title={`撤销机器「${machine.name}」？`}
          description="撤销后凭据将立即失效，Node 无法继续连接当前工作台。"
          confirmLabel="确认撤销机器"
          busyLabel="正在撤销…"
          variant="danger"
          busy={effectiveBusy}
          error={revokeError}
          onCancel={() => {
            if (!effectiveBusy) {
              setConfirmOpen(false)
              setRevokeError(null)
            }
          }}
          onConfirm={handleConfirmRevoke}
        />
      ) : null}
    </>
  )
}

function HarnessReason({ harness }: { harness: Harness }) {
  if (!harness.reason) return null
  if (harness.available && routineProbeReason.test(harness.reason)) {
    return (
      <details className="advanced harness-probe-details">
        <summary>检测详情<ChevronDown size={14} /></summary>
        <p className="field-hint">{harness.reason}</p>
      </details>
    )
  }
  return <p className="field-hint">{harness.reason}</p>
}

function HarnessRow({ harness, siblings }: { harness: Harness; siblings: readonly Harness[] }) {
  return (
    <div className="harness-row">
      <div>
        <strong className="harness-label"><HarnessIcon harness={harness} />{harnessLabel(harness, siblings)}</strong>
        <span className="mono">{harness.protocol}</span>
        <HarnessReason harness={harness} />
      </div>
      <span className={`status ${harness.available ? 'status-idle' : 'status-disconnected'}`}>
        <i />{harness.available ? '已安装' : '不可用'}
      </span>
    </div>
  )
}
