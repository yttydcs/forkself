import { useEffect, useRef, useState } from 'react'
import { Save } from 'lucide-react'
import type { PlatformApi } from './api'
import type { Configuration, ConfigurationCategory } from './resource-contract'
import type { ConfigurationVariablesResponse } from './configuration-variables-contract'
import { configurationCategoryConfigLabel } from './resource-contract'
import { ConfigurationFields, emptyConfiguration, validateConfiguration } from './configuration-fields'
import { Button, DiscardConfirmDialog, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

export function ConfigurationCreateDialog({ api, category, active, maxBytes, variables, onEnsureVariables, onOpenVariables, close, onSaved, onDirtyChange, onBusyChange }: { api: PlatformApi; category: ConfigurationCategory; active: boolean; maxBytes: number; variables?: ConfigurationVariablesResponse | null; onEnsureVariables?: () => void; onOpenVariables?: (prefill?: { name: string; secret: boolean }) => void; close: () => void; onSaved: (entry: Configuration) => void; onDirtyChange: (dirty: boolean) => void; onBusyChange: (busy: boolean) => void }) {
  const [draft, setDraft] = useState(() => emptyConfiguration(category))
  const [discard, setDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saving = useRef(false)
  const alive = useRef(true)
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved
  const identity = api.identityKey
  const initial = emptyConfiguration(category)
  const dirty = draft.name !== initial.name || draft.filename !== initial.filename || draft.kind !== initial.kind || draft.content !== initial.content
  useEffect(() => { onDirtyChange(dirty || busy); return () => onDirtyChange(false) }, [dirty, busy, onDirtyChange])
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  function requestClose() { if (saving.current) return; if (discard) setDiscard(false); else if (dirty) setDiscard(true); else close() }
  async function save() {
    if (saving.current) return
    saving.current = true; setBusy(true); setError(null)
    try {
      validateConfiguration(draft, maxBytes)
      const saved = await api.createConfiguration(draft)
      if (alive.current && api.identityKey === identity) onSavedRef.current(saved)
    } catch (caught) { if (alive.current && api.identityKey === identity) setError(errorMessage(caught)) }
    finally { saving.current = false; if (alive.current && api.identityKey === identity) setBusy(false) }
  }
  if (!active) return null
  const title = `新增${configurationCategoryConfigLabel(category)}`
  return <><Modal title={title} wide className="configuration-create-dialog" close={requestClose} preventClose={busy}>
    <form className="dialog-body configuration-editor configuration-create-form" aria-label={title} onSubmit={event => { event.preventDefault(); void save() }}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <fieldset disabled={busy}><ConfigurationFields draft={draft} category={category} creating disabled={busy} resourceKey={`create:${category}`} variables={variables} onEnsureVariables={onEnsureVariables} onOpenVariables={onOpenVariables ? prefill => { close(); onOpenVariables(prefill) } : undefined} onSave={() => { if (draft.name.trim()) void save() }} onChange={next => { setDraft(current => ({ ...current, ...next })); setError(null) }} /></fieldset>
      <div className="dialog-actions"><Button variant="quiet" disabled={busy} onClick={requestClose}>取消</Button><Button type="submit" variant="primary" disabled={busy || !draft.name.trim()}><Save size={15} />{busy ? '保存中…' : '保存配置'}</Button></div>
    </form>
  </Modal>
  <DiscardConfirmDialog
    open={discard}
    title="放弃未保存的配置？"
    description="关闭后将清除这份新增配置的草稿。"
    cancelLabel="继续编辑"
    confirmLabel="放弃草稿"
    onCancel={() => setDiscard(false)}
    onConfirm={close}
  />
  </>
}
