import { useEffect, useState } from 'react'
import { Puzzle } from 'lucide-react'
import type { PlatformApi } from './api'
import type { MessageAttachment } from './types'
import { mediaTypeOf, readPreviewBytes } from './attachment-preview'
import { usePersonalPlugins } from './personal-plugin-context'
import { PersonalPluginFrame } from './personal-plugin-frame'
import { maxPluginFileBytes, maxPluginZipBytes, pluginMatches } from './preview-plugin-contract'
import { PersonalPluginIcon, resolvePersonalPluginVisual } from './preview-plugin-icon'
import type { PreviewView } from './preview-views'
import { PreviewPluginTrial } from './preview-plugin-trial'
import { errorMessage } from './use-platform'
import './personal-preview.css'

export function usePersonalPreviewViews(file: MessageAttachment): PreviewView[] {
  const state = usePersonalPlugins()
  if (!state) return []
  return state.plugins
    .filter(plugin => plugin.enabled && pluginMatches(plugin, file))
    .map(plugin => ({
      id: `personal:${plugin.sha256}`, label: '个人 · ' + plugin.name, icon: resolvePersonalPluginVisual(plugin).Icon, layout: 'document',
    }))
}

export function DeliveredPluginTrial({ attachment, url }: { attachment: MessageAttachment; url: string }) {
  const plugins = usePersonalPlugins()
  const [open, setOpen] = useState(false)
  if (!plugins || !/\.fsplugin\.zip$/i.test(attachment.name ?? '') || (attachment.size ?? 0) > maxPluginZipBytes) return null
  return <>
    <button type="button" className="delivered-action-btn" onClick={() => setOpen(true)} aria-label="试用预览插件"
      disabled={plugins.loading || !!plugins.error} title={plugins.error ? '插件列表加载失败，请在账户中重新加载。' : undefined}>
      <Puzzle size={14} aria-hidden="true" /><span className="delivered-action-label">试用插件</span>
    </button>
    {open && <PreviewPluginTrial key={url} source={url} close={() => setOpen(false)} />}
  </>
}

type PreviewProps = { viewId: string; attachment: MessageAttachment; url: string }

export function PersonalPreviewRenderer({ viewId, attachment, url }: PreviewProps) {
  const state = usePersonalPlugins()
  const plugin = state?.plugins.find(item => item.enabled && 'personal:' + item.sha256 === viewId && pluginMatches(item, attachment))
  if (!state || !plugin) return <div className="attachment-preview-state" role="alert">此插件已停用或版本已变更，请重新选择视图。</div>
  return <section className="personal-preview">
    <div className="personal-preview-caption">
      <PersonalPluginIcon plugin={plugin} size={13} />
      <span>个人插件</span>
      <bdi>{plugin.name}</bdi>
      <span>v{plugin.version}</span>
      <span>仅当前文件</span>
    </div>
    <InstalledFrame key={JSON.stringify([viewId, url, attachment.name, attachment.mediaType, attachment.size])}
      api={state.api} pluginId={plugin.id} viewId={viewId} url={url} attachment={attachment} />
  </section>
}

function InstalledFrame({ api, pluginId, viewId, url, attachment }: PreviewProps & { api: PlatformApi; pluginId: string }) {
  const [result, setResult] = useState<{ html: string; bytes: Uint8Array; title: string } | { error: string }>()
  const { name, size } = attachment
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    async function load() {
      // A restored pane may refer to an older package with the same name.
      const plugin = await api.previewPlugin(pluginId, signal)
      if (plugin.id !== pluginId || !plugin.enabled || 'personal:' + plugin.sha256 !== viewId || !pluginMatches(plugin, { name, size })) {
        throw new Error('此插件已停用或版本已变更，请刷新插件列表。')
      }
      const bytes = await readPreviewBytes(url, signal, maxPluginFileBytes)
      return { html: plugin.html, bytes, title: '个人预览插件 · ' + plugin.name }
    }
    load().then(data => { if (!signal.aborted) setResult(data) },
      error => { if (!signal.aborted) setResult({ error: errorMessage(error) }) })
    return () => abort.abort()
  }, [api, pluginId, viewId, url, name, size])
  if (!result) return <div className="attachment-preview-state" role="status">正在加载个人插件…</div>
  if ('error' in result) return <div className="attachment-preview-state" role="alert">{result.error}</div>
  return <PersonalPluginFrame {...result} mime={mediaTypeOf(attachment)} name={name ?? ''} />
}
