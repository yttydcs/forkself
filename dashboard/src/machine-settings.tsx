import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { FormField } from './form-controls'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine, MachineSettingsInput, MachineSettingsOperation } from './types'
import { Button, DiscardConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import './machine-resources.css'

type Phase = 'idle' | 'saving' | 'waiting' | 'reloading' | 'uncertain' | 'error'
type RefreshMachines = (signal?: AbortSignal) => Promise<Machine[] | undefined>

type MachineSettingsProps = {
  api: PlatformApi
  machine: Machine
  active: boolean
  onRefresh: RefreshMachines
  onDirtyChange: (dirty: boolean) => void
  close: () => void
}

export function MachineSettingsDialog(props: MachineSettingsProps) {
  return (
    <EnsureToastProvider>
      <MachineSettingsDialogContent {...props} />
    </EnsureToastProvider>
  )
}

function MachineSettingsDialogContent({ api, machine, active, onRefresh, onDirtyChange, close }: MachineSettingsProps) {
  const toast = useToast()
  const inputId = useId()
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const boundary = useSyncExternalStore(api.subscribeAccountBoundary, () => api.accountBoundary)
  const [binding] = useState(() => ({ api, identity, id: machine.id, ownerId: machine.ownerId }))
  const [baseline, setBaseline] = useState(() => ({ capacity: machine.capacity, version: machine.settingsVersion ?? 0, instanceId: machine.instanceId }))
  const [capacity, setCapacity] = useState(String(machine.capacity))
  const [phase, setPhase] = useState<Phase>('idle')
  const [operation, setOperation] = useState<MachineSettingsOperation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [needsReload, setNeedsReload] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [pollRevision, setPollRevision] = useState(0)
  const attempt = useRef<MachineSettingsInput | null>(null)
  const request = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const current = useRef({ machine, active, identity })
  current.current = { machine, active, identity }
  const closeRef = useRef(close)
  closeRef.current = close

  const owner = !api.hasLegacyCredential && Boolean(binding.ownerId) && api === binding.api && identity === binding.identity && machine.id === binding.id && machine.ownerId === binding.ownerId && api.currentUser?.id === binding.ownerId
  const online = machine.online && !machine.revoked
  const sameInstance = baseline.instanceId === machine.instanceId
  const versionChanged = (machine.settingsVersion ?? 0) > baseline.version
  const dirty = capacity !== String(baseline.capacity)
  const replacedOperation = Boolean(operation && operation.instanceId !== machine.instanceId)
  const busy = ['saving', 'reloading'].includes(phase) || phase === 'waiting' && !replacedOperation
  const uncertainPost = phase === 'uncertain' && !operation
  const submitted = Boolean(operation) || phase === 'uncertain'
  const validCapacity = /^\d+$/.test(capacity) && Number(capacity) >= 1 && Number(capacity) <= 256
  const allowed = owner && active && boundary.status === 'ready' && api.accountVerified
  const scopeReady = allowed && online && machine.machineSettings === true && sameInstance

  function stillBound() {
    const latest = current.current
    return !api.hasLegacyCredential && binding.api === api && api.identityKey === binding.identity && api.currentUser?.id === binding.ownerId && latest.machine.id === binding.id && latest.machine.ownerId === binding.ownerId
  }

  function requestCurrent(controller: AbortController, token: number) {
    return !controller.signal.aborted && generation.current === token && request.current === controller && stillBound() && current.current.active && api.accountVerified
  }

  useEffect(() => { onDirtyChange(owner && (dirty || busy || uncertainPost)) }, [owner, dirty, busy, uncertainPost, onDirtyChange])
  useEffect(() => () => { request.current?.abort(); generation.current++; onDirtyChange(false) }, [onDirtyChange])
  useEffect(() => { if (!owner) closeRef.current() }, [owner])
  useEffect(() => {
    if (!allowed || !sameInstance || !online) request.current?.abort()
    return () => request.current?.abort()
  }, [allowed, sameInstance, online])

  async function confirm(next: MachineSettingsOperation) {
    const controller = new AbortController(), token = ++generation.current
    request.current?.abort()
    request.current = controller
    setPhase('saving')
    setError(null)
    try {
      const machines = await onRefresh(controller.signal)
      if (!requestCurrent(controller, token)) return
      const latest = machines?.find(item => item.id === binding.id && item.ownerId === binding.ownerId)
      if (!latest || latest.instanceId !== next.instanceId || current.current.machine.instanceId !== next.instanceId) throw new Error('设备已重启，请载入最新设置。')
      if (!next.result || (latest.settingsVersion ?? 0) < next.result.settingsVersion || latest.capacity !== next.result.capacity) throw new Error('机器设置已被更新，请载入最新设置。')
      toast.success('会话并发上限已更新。')
      close()
    } catch (caught) {
      if (stillBound() && generation.current === token) {
        setError(controller.signal.aborted ? '刷新已暂停，请载入最新设置确认。' : errorMessage(caught))
        setNeedsReload(true)
        setPhase('error')
      }
    } finally {
      if (request.current === controller) request.current = null
      if (controller.signal.aborted && stillBound() && generation.current === token) {
        setError('刷新已暂停，请载入最新设置确认。')
        setNeedsReload(true)
        setPhase('error')
      }
    }
  }

  function accept(next: MachineSettingsOperation) {
    const input = attempt.current
    if (!input || next.machineId !== binding.id || next.instanceId !== input.expectedInstanceId || next.requestedCapacity !== input.capacity || current.current.machine.instanceId !== next.instanceId) {
      setError('机器状态已变化，请载入最新设置。')
      setNeedsReload(true)
      setPhase('error')
      return
    }
    setOperation(next)
    if (next.status === 'succeeded') void confirm(next)
    else if (next.status === 'pending') setPhase('waiting')
    else {
      setError(next.error || (next.status === 'expired' ? '已超时请刷新。' : '设备未应用此设置，请载入最新状态后重试。'))
      setNeedsReload(true)
      setPhase('error')
    }
  }

  async function save() {
    if (!scopeReady || busy || !validCapacity || needsReload || versionChanged) return
    const input = uncertainPost && attempt.current ? attempt.current : { capacity: Number(capacity), expectedVersion: baseline.version, expectedInstanceId: baseline.instanceId }
    attempt.current = input
    const controller = new AbortController(), token = ++generation.current
    request.current?.abort()
    request.current = controller
    setPhase('saving')
    setError(null)
    setNotice(null)
    try {
      const next = await api.updateMachineSettings(binding.id, input, controller.signal)
      if (requestCurrent(controller, token)) accept(next)
    } catch (caught) {
      if (!stillBound() || generation.current !== token) return
      const uncertain = controller.signal.aborted || !(caught instanceof ApiError) || caught.status === 0 || caught.status >= 500
      setError(uncertain ? '未收到明确结果，可重试提交。' : errorMessage(caught))
      setNeedsReload(!uncertain && caught instanceof ApiError && caught.status === 409)
      setPhase(uncertain ? 'uncertain' : 'error')
    } finally {
      if (request.current === controller) request.current = null
      if (controller.signal.aborted && stillBound() && generation.current === token) {
        setError('未收到明确结果，可重试提交。')
        setPhase('uncertain')
      }
    }
  }

  useEffect(() => {
    if (phase !== 'waiting' || !operation || !allowed || replacedOperation) return
    const controller = new AbortController()
    let timer: number | undefined
    const valid = () => !controller.signal.aborted && stillBound() && current.current.active && api.accountVerified && current.current.machine.instanceId === operation.instanceId
    async function poll() {
      try {
        const next = await api.machineSettingsOperation(operation!.id, controller.signal)
        if (!valid()) return
        if (next.status !== 'pending') { accept(next); return }
        if (Date.now() >= Date.parse(next.expiresAt)) {
          setError('已超时请刷新。')
          setPhase('uncertain')
          return
        }
        timer = window.setTimeout(() => void poll(), 1000)
      } catch (caught) {
        if (valid()) {
          setError(`查询状态失败：${errorMessage(caught)}`)
          setPhase('uncertain')
        }
      }
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [api, identity, boundary.status, active, owner, machine.instanceId, machine.online, machine.revoked, machine.machineSettings, operation?.id, phase, pollRevision])

  async function reload() {
    if (!allowed || busy) return
    const controller = new AbortController(), token = ++generation.current
    request.current?.abort()
    request.current = controller
    setPhase('reloading')
    setError(null)
    try {
      const machines = await onRefresh(controller.signal)
      if (!requestCurrent(controller, token)) return
      const latest = machines?.find(item => item.id === binding.id && item.ownerId === binding.ownerId)
      if (!latest) throw new Error('这台机器不存在或你已失去访问权限。')
      setBaseline({ capacity: latest.capacity, version: latest.settingsVersion ?? 0, instanceId: latest.instanceId })
      setNeedsReload(false)
      setOperation(null)
      attempt.current = null
      setNotice(`当前上限为 ${latest.capacity}，可确认后再次保存。`)
      setPhase('idle')
    } catch (caught) {
      if (stillBound() && generation.current === token) {
        setError(controller.signal.aborted ? '载入已暂停，输入仍保留。' : errorMessage(caught))
        setPhase('error')
      }
    } finally {
      if (request.current === controller) request.current = null
      if (controller.signal.aborted && stillBound() && generation.current === token) {
        setError('载入已暂停，输入仍保留。')
        setPhase('error')
      }
    }
  }

  function requestClose() {
    if (busy) return
    if (dirty || phase === 'uncertain') setDiscard(true)
    else close()
  }

  if (!active || !owner || boundary.status !== 'ready') return null

  const mismatch = !sameInstance || versionChanged
  const conditionMessage = !online
    ? '机器当前离线或已撤销，上线后才能修改。'
    : machine.machineSettings !== true
      ? '请升级这台机器上的 Node 后修改并发上限。'
      : mismatch && (!busy || !sameInstance)
        ? '机器状态已变化，请载入最新设置。'
        : null
  const alertNotice = error ?? conditionMessage
  const statusText = phase === 'saving'
    ? (operation ? '设备已确认，正在刷新状态…' : '保存中…')
    : phase === 'waiting' && !replacedOperation
      ? '等待设备确认…'
      : phase === 'reloading'
        ? '载入中…'
        : null

  return <>
    <Modal title="会话并发上限" close={requestClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={event => { event.preventDefault(); void save() }}>
        <FormField
          label={`${machine.name}的并发上限`}
          htmlFor={inputId}
          hint="调整后仅影响新建会话，现有会话继续运行。"
          error={!validCapacity ? '请输入 1 到 256 的整数。' : undefined}
        >
          <div className="machine-settings-field">
            <input
              id={inputId}
              autoFocus
              type="number"
              inputMode="numeric"
              min={1}
              max={256}
              step={1}
              value={capacity}
              disabled={busy || uncertainPost}
              onChange={event => setCapacity(event.target.value)}
            />
            <span className="machine-settings-note" aria-hidden="true">1–256</span>
          </div>
        </FormField>
        {statusText ? <p className="machine-settings-note" role="status">{statusText}</p> : null}
        {alertNotice ? <Notice tone={error ? 'error' : 'warning'}>{alertNotice}</Notice> : null}
        {notice && !alertNotice ? <p className="machine-settings-note" role="status">{notice}</p> : null}
        <div className="dialog-actions">
          {phase === 'uncertain' && operation ? (
            <Button variant="quiet" onClick={() => { setError(null); setPhase('waiting'); setPollRevision(value => value + 1) }} disabled={!allowed || replacedOperation}>
              继续查看请求
            </Button>
          ) : null}
          {error || mismatch ? (
            <Button variant="quiet" disabled={busy} onClick={() => void reload()}>
              载入最新设置
            </Button>
          ) : null}
          <Button variant="quiet" disabled={busy} onClick={requestClose}>
            {submitted ? '关闭' : '取消'}
          </Button>
          <Button type="submit" variant="primary" disabled={!scopeReady || busy || !validCapacity || needsReload || versionChanged || !dirty && !uncertainPost}>
            {phase === 'waiting' && !replacedOperation ? '等待设备确认…' : phase === 'saving' ? '保存中…' : uncertainPost ? '重试提交' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
    {discard ? (
      <DiscardConfirmDialog
        title={submitted ? '关闭并发设置？' : undefined}
        description={submitted ? '关闭只会停止本页等待，不会取消已提交的请求。' : undefined}
        confirmLabel={submitted ? '停止等待并关闭' : '放弃修改'}
        onCancel={() => setDiscard(false)}
        onConfirm={close}
      />
    ) : null}
  </>
}
