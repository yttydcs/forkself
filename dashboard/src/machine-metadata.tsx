import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { PlatformApi } from './api'
import type { Machine } from './types'
import { FormField } from './form-controls'
import { EnsureToastProvider, useToast } from './toast'
import { Button, DiscardConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

type MachineMetadataProps = {
  api: PlatformApi
  machine: Machine
  active: boolean
  onSaved: (machine: Machine) => void
  onDirtyChange: (dirty: boolean) => void
  close: () => void
}

export function MachineMetadataDialog(props: MachineMetadataProps) {
  return (
    <EnsureToastProvider>
      <MachineMetadataDialogContent {...props} />
    </EnsureToastProvider>
  )
}

function MachineMetadataDialogContent({ api, machine, active, onSaved, onDirtyChange, close }: MachineMetadataProps) {
  const toast = useToast()
  const inputId = useId()
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const boundary = useSyncExternalStore(api.subscribeAccountBoundary, () => api.accountBoundary)
  const [ownerIdentity] = useState(identity)
  const [machineId] = useState(machine.id)
  const [baseline, setBaseline] = useState(machine.description ?? '')
  const [description, setDescription] = useState(machine.description ?? '')
  const [version, setVersion] = useState(machine.metadataVersion ?? 0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discard, setDiscard] = useState<'close' | 'reload' | null>(null)
  const request = useRef<AbortController | null>(null)
  const closeRef = useRef(close)
  closeRef.current = close

  const dirty = description !== baseline
  const charCount = Array.from(description).length
  const tooLong = charCount > 1024
  const owner = !api.hasLegacyCredential && Boolean(api.currentUser?.id && machine.ownerId === api.currentUser.id) && identity === ownerIdentity && machine.id === machineId

  useEffect(() => { onDirtyChange(owner && (dirty || saving)) }, [owner, dirty, saving, onDirtyChange])
  useEffect(() => () => { request.current?.abort(); onDirtyChange(false) }, [onDirtyChange])
  useEffect(() => { if (!owner) closeRef.current() }, [owner])
  useEffect(() => {
    if (boundary.status !== 'ready' || !owner) {
      request.current?.abort()
      setSaving(false)
    }
  }, [boundary.status, owner])

  function requestClose() {
    if (saving) return
    if (dirty) setDiscard('close')
    else close()
  }

  async function save() {
    if (!owner || !api.accountVerified || saving || !dirty || tooLong) return
    const controller = new AbortController()
    request.current = controller
    setSaving(true)
    setError(null)
    try {
      const updated = await api.updateMachineMetadata(machineId, { description, expectedVersion: version }, controller.signal)
      if (controller.signal.aborted || api.identityKey !== ownerIdentity || !api.accountVerified) return
      onSaved(updated)
      toast.success('机器描述已更新。')
      close()
    } catch (caught) {
      if (!controller.signal.aborted && api.identityKey === ownerIdentity) setError(errorMessage(caught))
    } finally {
      if (request.current === controller) { request.current = null; setSaving(false) }
    }
  }

  async function reload() {
    if (!owner) return
    const controller = new AbortController()
    request.current = controller
    setDiscard(null)
    setSaving(true)
    setError(null)
    try {
      const latest = (await api.machines(controller.signal)).find(item => item.id === machineId && Boolean(api.currentUser?.id && item.ownerId === api.currentUser.id))
      if (controller.signal.aborted || api.identityKey !== ownerIdentity || !api.accountVerified) return
      if (!latest) throw new Error('这台机器不存在或你已失去访问权限。')
      setBaseline(latest.description ?? '')
      setDescription(latest.description ?? '')
      setVersion(latest.metadataVersion ?? 0)
      onSaved(latest)
    } catch (caught) {
      if (!controller.signal.aborted && api.identityKey === ownerIdentity) setError(errorMessage(caught))
    } finally {
      if (request.current === controller) { request.current = null; setSaving(false) }
    }
  }

  if (!active || !owner || boundary.status !== 'ready') return null
  return <>
    <Modal title="机器描述" close={requestClose} preventClose={saving}>
      <form className="dialog-body" onSubmit={event => { event.preventDefault(); void save() }}>
        <FormField
          label={`${machine.name}的描述`}
          htmlFor={inputId}
          error={tooLong ? `描述最多 1024 个字符（当前 ${charCount}）。` : undefined}
        >
          <textarea
            id={inputId}
            autoFocus
            value={description}
            disabled={saving}
            onChange={event => setDescription(event.target.value)}
            placeholder="用途、位置或你希望记住的信息"
          />
        </FormField>
        {error ? (
          <Notice tone="error">
            {error}
            <Button variant="quiet" size="sm" disabled={saving} onClick={() => dirty ? setDiscard('reload') : void reload()}>
              载入最新描述
            </Button>
          </Notice>
        ) : null}
        <div className="dialog-actions">
          <Button variant="quiet" disabled={saving} onClick={requestClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={!dirty || saving || tooLong}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
    {discard ? (
      <DiscardConfirmDialog
        onCancel={() => setDiscard(null)}
        onConfirm={() => { if (discard === 'reload') void reload(); else close() }}
      />
    ) : null}
  </>
}
