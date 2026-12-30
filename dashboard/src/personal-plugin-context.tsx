import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PlatformApi } from './api'
import { pluginMatches, type PersonalPreviewPlugin } from './preview-plugin-contract'
import type { MessageAttachment } from './types'
import { errorMessage } from './use-platform'

type PluginState = {
  api: PlatformApi
  plugins: PersonalPreviewPlugin[]
  error?: string
  loading: boolean
  refresh: () => void
  changed: (id: string, plugin?: PersonalPreviewPlugin) => void
}

const Context = createContext<PluginState | null>(null)

export function PersonalPluginProvider({ api, children }: { api: PlatformApi; children: ReactNode }) {
  const verified = !api.hasLegacyCredential && !!api.currentUser && api.accountVerified
  // Keep the workbench mounted while the browser revalidates its account.
  return <AccountPlugins key={api.identityKey} api={api} verified={verified}>{children}</AccountPlugins>
}

function AccountPlugins({ api, verified, children }: { api: PlatformApi; verified: boolean; children: ReactNode }) {
  const [plugins, setPlugins] = useState<PersonalPreviewPlugin[]>([])
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  const pending = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    if (!verified || !api.accountVerified) return
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    api.previewPlugins(request.signal).then(list => {
      if (request.signal.aborted) return
      setPlugins(previous => previous.length === list.length && list.every((entry, i) =>
        entry.sha256 === previous[i].sha256 && entry.enabled === previous[i].enabled && entry.icon === previous[i].icon) ? previous : list)
      setError(undefined)
      setLoading(false)
    }, cause => {
      if (request.signal.aborted) return
      setPlugins([])
      setError(errorMessage(cause))
      setLoading(false)
    })
  }, [api, verified])
  useEffect(() => {
    if (!verified) return
    refresh()
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      pending.current?.abort()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [verified, refresh])
  const changed = useCallback((id: string, plugin?: PersonalPreviewPlugin) => {
    pending.current?.abort()
    setPlugins(list => {
      const others = list.filter(item => item.id !== id)
      return plugin ? [...others, plugin] : others
    })
    setLoading(false)
    refresh()
  }, [refresh])
  const state = useMemo(() => ({ api, plugins, loading, error, refresh, changed }),
    [api, plugins, loading, error, refresh, changed])
  return <Context.Provider value={verified ? state : null}>{children}</Context.Provider>
}

export function usePersonalPlugins() {
  return useContext(Context)
}

export function useCanPreviewPersonal() {
  const state = usePersonalPlugins()
  return useCallback((file: MessageAttachment) =>
    !!state?.plugins.some(plugin => plugin.enabled && pluginMatches(plugin, file)), [state])
}
