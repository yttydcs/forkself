import { useRef, useState } from 'react'
import { Trash2, Upload } from 'lucide-react'
import { Switch, UIButton } from '@/components/ui'
import { usePersonalPlugins } from './personal-plugin-context'
import { PersonalPluginIcon } from './preview-plugin-icon'
import { PreviewPluginTrial } from './preview-plugin-trial'
import type { PersonalPreviewPlugin } from './preview-plugin-contract'
import { ConfirmDialog, Notice } from './ui'
import { errorMessage } from './use-platform'
import './personal-preview.css'

export function AccountPreviewPlugins() {
  const state = usePersonalPlugins()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [remove, setRemove] = useState<PersonalPreviewPlugin>()
  if (!state) return null

  async function change(plugin: PersonalPreviewPlugin, action: 'toggle' | 'remove') {
    if (!state || busy) return
    setBusy(true)
    setError('')
    try {
      if (action === 'remove') {
        await state.api.removePreviewPlugin(plugin.id, plugin.sha256)
        state.changed(plugin.id)
        setRemove(undefined)
      } else {
        const saved = await state.api.setPreviewPluginEnabled(plugin.id, plugin.sha256, !plugin.enabled)
        state.changed(plugin.id, saved)
      }
    } catch (cause) {
      setError(errorMessage(cause))
      state.refresh()
    } finally {
      setBusy(false)
    }
  }

  return <section className="account-group personal-plugins" aria-label="我的预览插件">
    <div className="account-group-row personal-plugin-row">
      <div className="personal-plugin-info">
        <strong>我的预览插件</strong>
        <span>仅对你生效。内置预览已默认启用。</span>
      </div>
      <input type="file" hidden ref={input} aria-label="选择预览插件包" accept=".zip" onChange={event => {
        setFile(event.target.files?.[0])
        event.target.value = ''
        setError('')
      }} />
      <UIButton variant="outline" size="sm" onClick={() => input.current?.click()}
        disabled={busy || state.loading || !!state.error}>
        <Upload size={13} aria-hidden="true" />从 ZIP 安装
      </UIButton>
    </div>
    {(state.error || (error && !remove)) && <div className="account-group-row">
      <Notice tone="error">{state.error || error}</Notice>
      {state.error && <UIButton variant="ghost" size="sm" onClick={state.refresh}>重新加载</UIButton>}
    </div>}
    {state.plugins.map(plugin => <div className="account-group-row personal-plugin-row" key={plugin.id}>
      <PersonalPluginIcon plugin={plugin} size={16} />
      <div className="personal-plugin-info">
        <strong><bdi>{plugin.name}</bdi> · v{plugin.version}</strong>
        <span>{plugin.id} · {plugin.extensions.join('、')}</span>
      </div>
      <Switch aria-label={'启用 ' + plugin.name} checked={plugin.enabled} disabled={busy}
        onCheckedChange={() => void change(plugin, 'toggle')} />
      <UIButton size="icon-sm" variant="ghost" aria-label={'卸载 ' + plugin.name} title="卸载" disabled={busy}
        onClick={() => { setError(''); setRemove(plugin) }}>
        <Trash2 size={14} aria-hidden="true" />
      </UIButton>
    </div>)}
    {file && <PreviewPluginTrial source={file} close={() => setFile(undefined)} />}
    {remove && <ConfirmDialog title={'卸载 ' + remove.name + '？'} description="文件和标注会保留。已有预览将切回内置视图，没有可用视图的文件仍可下载。"
      confirmLabel="卸载" variant="danger" busy={busy} error={error || undefined}
      onCancel={() => { setRemove(undefined); setError('') }} onConfirm={() => change(remove, 'remove')} />}
  </section>
}
