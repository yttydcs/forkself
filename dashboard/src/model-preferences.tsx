import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import type { ModelPreferences } from './model-preference-contract'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'

type Context = {
  preferences: ModelPreferences
  ready: boolean
  loading: boolean
  busy: boolean
  error: string | null
  available: boolean
  reload: () => void
  clearError: () => void
  toggle: (harnessKey: string, modelId: string) => Promise<void>
}
const empty: ModelPreferences = { version: 0, modelPins: {} }
const ModelPreferenceContext = createContext<Context>({
  preferences: empty,
  ready: false,
  loading: false,
  busy: false,
  error: null,
  available: false,
  reload: () => {},
  clearError: () => {},
  toggle: async () => {},
})
export const useModelPreferences = () => useContext(ModelPreferenceContext)

function ModelPreferencesProviderInner({ api, identityKey, children }: { api: PlatformApi; identityKey: string; children: ReactNode }) {
  const [preferences, setPreferences] = useState(empty)
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const toast = useToast()
  const available = Boolean(api.currentUser && !api.hasLegacyCredential)
  const prevScopeRef = useRef<{ api: PlatformApi; identityKey: string; available: boolean } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const prev = prevScopeRef.current
    const scopeChanged = !prev || prev.api !== api || prev.identityKey !== identityKey || prev.available !== available
    prevScopeRef.current = { api, identityKey, available }
    if (scopeChanged) {
      setPreferences(empty)
      setReady(false)
      setBusy(false)
    }
    setError(null)
    if (!available) {
      setLoading(false)
      return () => controller.abort()
    }
    setLoading(true)
    void api.modelPreferences(controller.signal)
      .then(value => {
        if (!controller.signal.aborted) {
          setPreferences(value)
          setReady(true)
        }
      })
      .catch(caught => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, identityKey, available, revision])

  const reload = useCallback(() => {
    setRevision(value => value + 1)
  }, [])

  const clearError = useCallback(() => {
    setError(null)
  }, [])

  const toggle = useCallback(async (harnessKey: string, modelId: string) => {
    if (!available || !ready || busy || !harnessKey) return
    const expectedIdentity = api.identityKey
    const existing = preferences.modelPins[harnessKey] ?? []
    if (!existing.includes(modelId) && existing.length >= 64) {
      toast.warning('此 Harness 的置顶模型已达到上限，请先取消一个置顶。')
      return
    }
    const pins = existing.includes(modelId) ? existing.filter(id => id !== modelId) : [...existing, modelId]
    const modelPins = { ...preferences.modelPins, [harnessKey]: pins }
    setBusy(true)
    setError(null)
    try {
      const saved = await api.updateModelPreferences(preferences.version, modelPins)
      if (api.identityKey === expectedIdentity) setPreferences(saved)
    } catch (caught) {
      if (api.identityKey !== expectedIdentity) return
      if (caught instanceof ApiError && caught.code === 'RESOURCE_CHANGED') {
        try {
          const current = await api.modelPreferences()
          if (api.identityKey === expectedIdentity) {
            setPreferences(current)
            toast.warning('模型偏好已在其他设备更新，已重新加载。请再次点击星标。')
          }
        } catch (refreshError) {
          if (api.identityKey === expectedIdentity) {
            setReady(false)
            setError(`无法重新加载模型偏好：${errorMessage(refreshError)}`)
          }
        }
      } else {
        toast.error(`置顶未保存：${errorMessage(caught)}`)
      }
    } finally {
      if (api.identityKey === expectedIdentity) setBusy(false)
    }
  }, [api, available, ready, busy, preferences, toast])

  return (
    <ModelPreferenceContext.Provider value={{ preferences, ready, loading, busy, error, available, reload, clearError, toggle }}>
      {children}
    </ModelPreferenceContext.Provider>
  )
}

export function ModelPreferencesProvider({ api, identityKey, children }: { api: PlatformApi; identityKey: string; children: ReactNode }) {
  return (
    <EnsureToastProvider>
      <ModelPreferencesProviderInner api={api} identityKey={identityKey}>
        {children}
      </ModelPreferencesProviderInner>
    </EnsureToastProvider>
  )
}
