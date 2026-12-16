import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from './api'
import { CheckboxControl, FormField } from './form-controls'
import { SelectControl } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { Button, DiscardConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import type { RemoteWorkspace } from './use-remote-workspace'
import { useRemoteDirty } from './use-remote-workspace'

export function RemoteDialogs({ remote }: { remote: RemoteWorkspace }) {
  return (
    <EnsureToastProvider>
      {remote.setup ? <RemoteSetup key={`${remote.identity}:${remote.setup.id}`} remote={remote} /> : null}
      {remote.trust ? <RemoteTrust key={`${remote.identity}:${remote.trust.challenge.id}`} remote={remote} /> : null}
    </EnsureToastProvider>
  )
}

function RemoteSetup({ remote }: { remote: RemoteWorkspace }) {
  const toast = useToast()
  const device = remote.setup!
  const [selected, setSelected] = useState('')
  const [initial, setInitial] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [conflict, setConflict] = useState(false)
  const [discard, setDiscard] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setConflict(false)
    void remote.readSettings(device, controller.signal, reload > 0)
      .then(value => {
        if (controller.signal.aborted) return
        const eligible = remote.eligible()
        setInitial(value.executorMachineId ?? '')
        setSelected(previous => previous || value.executorMachineId || (eligible.length === 1 ? eligible[0].id : ''))
        setError(null)
        setConflict(false)
      })
      .catch(caught => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [remote.api, remote.identity, device.id, device.version, reload])

  const dirty = selected !== initial
  useRemoteDirty(remote, busy || dirty)
  if (!remote.enabled) return null

  const eligible = remote.eligible()
  const canSave = !busy && !loading && !conflict && eligible.some(item => item.id === selected)

  function requestClose() {
    if (busy) return
    if (dirty) setDiscard(true)
    else remote.closeSetup()
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canSave) return
    setBusy(true)
    setError(null)
    try {
      await remote.saveSettings(device, selected)
      toast.success('连接设置已保存。')
    } catch (caught) {
      setError(errorMessage(caught))
      if (caught instanceof ApiError && caught.status === 409) setConflict(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Modal title={`${device.name} · 连接设置`} close={requestClose} preventClose={busy}>
        <form className="dialog-body" onSubmit={event => void save(event)}>
          <FormField label="执行设备" className="field-block" required>
            <SelectControl
              label="执行设备"
              placeholder="选择已连接的 Node"
              value={selected}
              options={eligible.map(machine => ({ value: machine.id, label: machine.name }))}
              disabled={loading || busy}
              onChange={value => {
                setSelected(value)
                if (!conflict) setError(null)
              }}
            />
          </FormField>
          {!loading && !eligible.length ? (
            <Notice>没有可用的执行设备，请先在「设备」接入支持远程连接的在线 Node。</Notice>
          ) : null}
          {device.type === 'ssh' && remote.settings[device.id]?.sshHostKeyFingerprint ? (
            <FormField label="已信任主机指纹">
              <code className="remote-fingerprint">{remote.settings[device.id].sshHostKeyFingerprint}</code>
            </FormField>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          <div className="dialog-actions">
            {error || conflict ? (
              <Button variant="quiet" disabled={busy} onClick={() => setReload(value => value + 1)}>
                重新读取
              </Button>
            ) : null}
            <Button variant="quiet" disabled={busy} onClick={requestClose}>取消</Button>
            <Button type="submit" variant="primary" disabled={!canSave}>
              {busy ? '保存中…' : '保存'}
            </Button>
          </div>
        </form>
      </Modal>
      {discard ? (
        <DiscardConfirmDialog
          onCancel={() => setDiscard(false)}
          onConfirm={() => { setDiscard(false); remote.closeSetup() }}
        />
      ) : null}
    </>
  )
}

function RemoteTrust({ remote }: { remote: RemoteWorkspace }) {
  const toast = useToast()
  const { device, challenge } = remote.trust!
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const expiresAtMs = Date.parse(challenge.expiresAt)
  const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= now

  useEffect(() => {
    setNow(Date.now())
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expiresAtMs - Date.now() + 50, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expiresAtMs])

  useRemoteDirty(remote, busy || confirmed)
  if (!remote.enabled) return null

  const isKeyChange = Boolean(challenge.previousFingerprint)

  function requestClose() {
    if (busy) return
    if (confirmed) setDiscard(true)
    else remote.closeTrust()
  }

  async function approve(event: FormEvent) {
    event.preventDefault()
    if (busy || !confirmed || expired) return
    setBusy(true)
    setError(null)
    try {
      await remote.approveTrust()
      toast.success('已信任主机密钥。')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Modal title={isKeyChange ? '确认 SSH 主机密钥变化' : '确认 SSH 主机密钥'} close={requestClose} preventClose={busy}>
        <form className="dialog-body" onSubmit={event => void approve(event)}>
          <p>{device.name} · {challenge.host}:{challenge.port}</p>
          {challenge.previousFingerprint ? (
            <FormField label="原指纹">
              <code className="remote-fingerprint">{challenge.previousFingerprint}</code>
            </FormField>
          ) : null}
          <FormField label={isKeyChange ? '新指纹' : '主机指纹'}>
            <code className="remote-fingerprint">{challenge.fingerprint}</code>
          </FormField>
          <CheckboxControl
            checked={confirmed}
            disabled={busy || expired}
            onChange={event => setConfirmed(event.target.checked)}
          >
            我已通过可信渠道核对这个指纹
          </CheckboxControl>
          {expired ? <Notice tone="warning">核对请求已过期，请重新连接以获取新的指纹。</Notice> : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          <div className="dialog-actions">
            <Button variant="quiet" disabled={busy} onClick={requestClose}>取消</Button>
            <Button
              type="submit"
              variant={isKeyChange ? 'danger' : 'primary'}
              disabled={busy || !confirmed || expired}
            >
              {busy ? '保存中…' : isKeyChange ? '确认变更并信任' : '信任此主机'}
            </Button>
          </div>
        </form>
      </Modal>
      {discard ? (
        <DiscardConfirmDialog
          onCancel={() => setDiscard(false)}
          onConfirm={() => { setDiscard(false); remote.closeTrust() }}
        />
      ) : null}
    </>
  )
}
