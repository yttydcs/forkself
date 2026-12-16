import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent } from 'react'
import type { PlatformApi } from './api'
import { credentialTypeLabels, credentialTypes } from './device-resource-contract'
import type { Credential, CredentialInput } from './device-resource-contract'
import { FormField } from './form-controls'
import { SelectControl } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice } from './ui'
import { useProfileEditor } from './use-profile-editor'
import { errorMessage } from './use-platform'
import './private-profiles.css'

type DeviceCredentialsProps = {
  api: PlatformApi
  active: boolean
  credentialId?: string
  disabled?: boolean
  onSelect: (id: string) => void
  onDirtyChange: (dirty: boolean) => void
  onEntriesChanged?: () => void
}

export function DeviceCredentials(props: DeviceCredentialsProps) {
  return (
    <EnsureToastProvider>
      <DeviceCredentialsContent {...props} />
    </EnsureToastProvider>
  )
}

function DeviceCredentialsContent({ api, active, credentialId, disabled = false, onSelect, onDirtyChange, onEntriesChanged }: DeviceCredentialsProps) {
  const toast = useToast()
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const nameId = useId()
  const usernameId = useId()
  const secretId = useId()
  const notesId = useId()

  const [modalOpen, setModalOpen] = useState(false)
  const [revealed, setRevealed] = useState<string | null>(null)
  const [revealing, setRevealing] = useState(false)
  const [revealConfirm, setRevealConfirm] = useState(false)
  const [discardCloseOpen, setDiscardCloseOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; secret?: string }>({})

  const revealRequest = useRef<AbortController | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const originalType = useRef<CredentialInput['type'] | null>(null)
  const lastAttempt = useRef<{ draft: CredentialInput; input: CredentialInput } | null>(null)
  const lastSavedId = useRef<string | null>(null)

  const adapter = useMemo(() => ({
    empty: { name: '', type: 'password' as const, notes: '', secret: '' } as CredentialInput,
    list: (signal: AbortSignal) => api.credentials(signal),
    detail: (id: string, signal: AbortSignal) => api.credential(id, signal),
    draft: (entry: Credential & { notes: string }): CredentialInput => {
      originalType.current = entry.type
      return { name: entry.name, type: entry.type, username: entry.username, notes: entry.notes, secret: '' }
    },
    afterSave: (draft: CredentialInput): CredentialInput => ({ ...draft, secret: '' }),
    save: async (draft: CredentialInput, id: string | null, version: number | null, signal: AbortSignal) => {
      if (!draft.name.trim()) throw new Error('请填写凭据名称。')
      if ((!id || originalType.current !== draft.type) && !draft.secret?.trim()) {
        throw new Error(id ? '变更凭据类型需要填写新的密钥内容。' : '请填写密钥内容。')
      }
      if (lastAttempt.current?.draft !== draft) {
        lastAttempt.current = { draft, input: { ...draft, ...(draft.secret ? {} : { secret: undefined }) } }
      }
      const result = await api.saveCredential(id, lastAttempt.current!.input, version ?? undefined, signal)
      lastAttempt.current = null
      originalType.current = result.type
      lastSavedId.current = result.id
      return result
    },
    remove: async (id: string, version: number, signal: AbortSignal) => {
      try {
        await api.deleteCredential(id, version, signal)
      } catch (caught) {
        if (!signal.aborted) setDeleteError(errorMessage(caught))
        throw caught
      }
    },
  }), [api])

  const editor = useProfileEditor(api, adapter, active, onDirtyChange)
  const revealScope = `${identity}:${editor.selectedId}:${editor.version}`
  const currentScope = useRef(revealScope)
  currentScope.current = revealScope

  useEffect(() => {
    lastAttempt.current = null
    originalType.current = null
    lastSavedId.current = null
    revealRequest.current?.abort()
    setRevealed(null)
    setRevealing(false)
    setRevealConfirm(false)
    setDiscardCloseOpen(false)
    setDeleteOpen(false)
    setDeleteError(null)
    setFieldErrors({})
    setModalOpen(false)
  }, [api, identity])

  useEffect(() => {
    revealRequest.current?.abort()
    setRevealed(null)
    setRevealing(false)
    setRevealConfirm(false)
    return () => revealRequest.current?.abort()
  }, [api, active, modalOpen, revealScope])

  useEffect(() => {
    lastAttempt.current = null
  }, [api, revealScope])

  useEffect(() => api.subscribeAccountBoundary(() => {
    if (!api.accountVerified) {
      revealRequest.current?.abort()
      setRevealed(null)
      setRevealing(false)
      setRevealConfirm(false)
    }
  }), [api])

  async function reveal() {
    if (!editor.selectedId || editor.version === null || revealing || !active || !api.accountVerified) return
    const controller = new AbortController()
    const scope = revealScope
    revealRequest.current?.abort()
    revealRequest.current = controller
    setRevealing(true)
    editor.setError(null)
    try {
      const secret = await api.revealCredential(editor.selectedId, editor.version, controller.signal)
      if (!controller.signal.aborted && active && modalOpen && scope === currentScope.current && api.accountVerified) {
        setRevealed(secret)
        setRevealConfirm(false)
      }
    } catch (caught) {
      if (!controller.signal.aborted && scope === currentScope.current) editor.setError(errorMessage(caught))
    } finally {
      if (!controller.signal.aborted && scope === currentScope.current) setRevealing(false)
    }
  }

  function openManageModal() {
    if (disabled || editor.busy) return
    setFieldErrors({})
    setRevealed(null)
    setRevealConfirm(false)
    const targetId = credentialId || editor.entries[0]?.id || null
    editor.select(targetId, true)
    setModalOpen(true)
  }

  function openNewModal() {
    if (disabled || editor.busy) return
    setFieldErrors({})
    setRevealed(null)
    setRevealConfirm(false)
    editor.select(null, true)
    setModalOpen(true)
  }

  function closeModalNow() {
    revealRequest.current?.abort()
    setRevealed(null)
    setRevealing(false)
    setRevealConfirm(false)
    setDiscardCloseOpen(false)
    setFieldErrors({})
    editor.clearSelection()
    setModalOpen(false)
  }

  function requestCloseModal() {
    if (editor.busy) return
    if (editor.dirty) setDiscardCloseOpen(true)
    else closeModalNow()
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (editor.busy || editor.loading) return
    const nextErrors: { name?: string; secret?: string } = {}
    if (!editor.draft.name.trim()) nextErrors.name = '请填写凭据名称。'
    if ((!editor.selectedId || originalType.current !== editor.draft.type) && !editor.draft.secret?.trim()) {
      nextErrors.secret = editor.selectedId ? '变更凭据类型需要填写新的密钥内容。' : '请填写密钥内容。'
    }
    if (nextErrors.name || nextErrors.secret) {
      setFieldErrors(nextErrors)
      return
    }
    setFieldErrors({})
    const wasNew = !editor.selectedId
    const expectedIdentity = identity
    lastSavedId.current = null
    setRevealed(null)
    setRevealConfirm(false)
    const ok = await editor.save()
    if (ok && lastSavedId.current && api.identityKey === expectedIdentity && api.accountVerified) {
      const savedId = lastSavedId.current
      onSelect(savedId)
      onEntriesChanged?.()
      toast.success(wasNew ? '连接凭据已创建并关联。' : '连接凭据已保存。')
      setModalOpen(false)
    }
  }

  async function handleConfirmDelete() {
    const deletedId = editor.selectedId
    if (!deletedId || editor.busy) return
    if (editor.version === null) {
      setDeleteError('尚未获取到最新资源版本，请刷新后重试。')
      return
    }
    setDeleteError(null)
    const ok = await editor.remove()
    if (ok) {
      setDeleteOpen(false)
      setRevealed(null)
      setRevealConfirm(false)
      if (deletedId === credentialId) onSelect('')
      onEntriesChanged?.()
      toast.success('连接凭据已删除。')
      setModalOpen(false)
    } else {
      editor.setError(null)
    }
  }

  const isFileType = editor.draft.type === 'ssh_key' || editor.draft.type === 'kubeconfig'
  const secretRequired = !editor.selectedId || originalType.current !== editor.draft.type

  return (
    <section className="machine-section profile-credentials-section" aria-label="设备连接凭据">
      <div className="machine-section-head">
        <h2>连接凭据</h2>
      </div>
      <div className="machine-card-panel profile-credentials-card">
        <div className="profile-list-tools">
          <SelectControl
            label="关联凭据"
            placeholder="不关联"
            value={credentialId ?? ''}
            disabled={disabled || editor.busy || editor.listLoading}
            options={[{ value: '', label: '不关联' }, ...editor.entries.map(entry => ({ value: entry.id, label: entry.name }))]}
            onChange={onSelect}
          />
          <Button variant="default" size="sm" disabled={disabled || editor.busy} onClick={openManageModal}>管理</Button>
          <Button variant="default" size="sm" disabled={disabled || editor.busy} onClick={openNewModal}>新建凭据</Button>
        </div>
      </div>

      {modalOpen && active ? (
        <Modal title={editor.selectedId ? '编辑连接凭据' : '新建连接凭据'} close={requestCloseModal} preventClose={editor.busy}>
          <form className="dialog-body" onSubmit={event => void handleSubmit(event)}>
            <FormField label="编辑对象" className="field-block">
              <SelectControl
                label="编辑凭据"
                placeholder="新建凭据"
                value={editor.selectedId ?? ''}
                disabled={editor.busy}
                options={[{ value: '', label: '新建凭据' }, ...editor.entries.map(entry => ({ value: entry.id, label: entry.name }))]}
                onChange={value => {
                  setFieldErrors({})
                  editor.select(value || null)
                }}
              />
            </FormField>

            <div className="profile-fields">
              <FormField label="凭据名称" required error={fieldErrors.name} htmlFor={nameId}>
                <input
                  id={nameId}
                  autoFocus
                  value={editor.draft.name}
                  disabled={editor.busy || editor.loading}
                  onChange={event => {
                    setFieldErrors(prev => (prev.name ? { ...prev, name: undefined } : prev))
                    editor.update({ name: event.target.value })
                  }}
                />
              </FormField>
              <FormField label="凭据类型" className="field-block">
                <SelectControl
                  label="凭据类型"
                  value={editor.draft.type}
                  disabled={editor.busy || editor.loading}
                  options={credentialTypes.map(type => ({ value: type, label: credentialTypeLabels[type] }))}
                  onChange={type => {
                    setFieldErrors(prev => (prev.secret ? { ...prev, secret: undefined } : prev))
                    editor.update({ type: type as CredentialInput['type'] })
                  }}
                />
              </FormField>
            </div>

            <FormField label="用户名（可选）" htmlFor={usernameId}>
              <input
                id={usernameId}
                autoComplete="off"
                value={editor.draft.username ?? ''}
                disabled={editor.busy || editor.loading}
                onChange={event => editor.update({ username: event.target.value })}
              />
            </FormField>

            <FormField
              label={editor.selectedId ? '替换密钥（留空保留）' : '密钥内容'}
              required={secretRequired}
              error={fieldErrors.secret}
              htmlFor={secretId}
              action={isFileType ? (
                <>
                  <Button variant="quiet" size="sm" disabled={editor.busy || editor.loading} onClick={() => fileInput.current?.click()}>
                    从文件填入
                  </Button>
                  <input
                    ref={fileInput}
                    className="sr-only"
                    tabIndex={-1}
                    type="file"
                    aria-label="选择凭据文件"
                    onChange={event => {
                      const file = event.currentTarget.files?.[0]
                      event.currentTarget.value = ''
                      if (!file) return
                      const scope = revealScope
                      void editor.action(async () => {
                        if (file.size > 262144) throw new Error('凭据文件不能超过 256 KB。')
                        const secret = await file.text()
                        if (scope === currentScope.current && api.accountVerified) {
                          setFieldErrors(prev => (prev.secret ? { ...prev, secret: undefined } : prev))
                          editor.update({ secret })
                          toast.success('已从文件读取密钥内容。')
                        }
                      })
                    }}
                  />
                </>
              ) : undefined}
            >
              {isFileType ? (
                <textarea
                  id={secretId}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="粘贴多行凭据内容"
                  value={editor.draft.secret ?? ''}
                  disabled={editor.busy || editor.loading}
                  onChange={event => {
                    setFieldErrors(prev => (prev.secret ? { ...prev, secret: undefined } : prev))
                    editor.update({ secret: event.target.value })
                  }}
                />
              ) : (
                <input
                  id={secretId}
                  type="password"
                  autoComplete="new-password"
                  value={editor.draft.secret ?? ''}
                  disabled={editor.busy || editor.loading}
                  onChange={event => {
                    setFieldErrors(prev => (prev.secret ? { ...prev, secret: undefined } : prev))
                    editor.update({ secret: event.target.value })
                  }}
                />
              )}
            </FormField>

            {editor.selectedId ? (
              <div className="profile-secret-line">
                <output aria-label="已保存密钥">••••••••</output>
                {revealed !== null ? (
                  <Button variant="quiet" size="sm" onClick={() => { setRevealed(null); setRevealConfirm(false) }}>
                    隐藏密钥
                  </Button>
                ) : revealConfirm ? (
                  <>
                    <span>确认在当前页面明文显示？</span>
                    <Button variant="quiet" size="sm" disabled={revealing} onClick={() => setRevealConfirm(false)}>取消</Button>
                    <Button variant="danger" size="sm" disabled={revealing} onClick={() => void reveal()}>
                      {revealing ? '读取中…' : '确认显示'}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={revealing || editor.dirty || editor.loading || editor.busy}
                    onClick={() => setRevealConfirm(true)}
                  >
                    显示已保存密钥
                  </Button>
                )}
              </div>
            ) : null}
            {revealed !== null ? <pre className="profile-revealed-secret" aria-label="已显示的密钥">{revealed}</pre> : null}

            <FormField label="备注" htmlFor={notesId}>
              <textarea
                id={notesId}
                value={editor.draft.notes}
                disabled={editor.busy || editor.loading}
                onChange={event => editor.update({ notes: event.target.value })}
              />
            </FormField>

            {editor.error ? (
              <Notice tone="error">
                {editor.error}
                <Button variant="quiet" size="sm" disabled={editor.busy} onClick={editor.reload}>重新载入</Button>
              </Notice>
            ) : null}

            <div className="dialog-actions">
              {editor.selectedId ? (
                <Button
                  variant="danger"
                  className="dialog-actions-start"
                  disabled={editor.busy}
                  onClick={() => { setDeleteError(null); setDeleteOpen(true) }}
                >
                  删除凭据
                </Button>
              ) : null}
              <Button variant="quiet" disabled={editor.busy} onClick={requestCloseModal}>取消</Button>
              <Button type="submit" variant="primary" disabled={editor.busy || editor.loading || !editor.dirty}>
                {editor.busy ? '保存中…' : '保存凭据'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {editor.pending && active && modalOpen ? (
        <DiscardConfirmDialog
          onCancel={() => editor.setPending(null)}
          onConfirm={() => {
            setFieldErrors({})
            setRevealed(null)
            setRevealConfirm(false)
            editor.discardPending()
          }}
        />
      ) : null}

      {discardCloseOpen && active && modalOpen ? (
        <DiscardConfirmDialog
          onCancel={() => setDiscardCloseOpen(false)}
          onConfirm={closeModalNow}
        />
      ) : null}

      <ConfirmDialog
        open={deleteOpen && active && modalOpen}
        title="删除连接凭据？"
        description="如果仍有设备关联此凭据，请先解除关联。"
        confirmLabel="确认删除"
        variant="danger"
        busy={editor.busy}
        error={deleteError}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleConfirmDelete}
      />
    </section>
  )
}
