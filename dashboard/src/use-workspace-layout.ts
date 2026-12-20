import { useEffect, useLayoutEffect, useRef } from 'react'
import type { PlatformApi } from './api'
import { subscribeKernelHints } from './kernel-hints'
import type { ToastApi } from './toast'
import { startWorkspaceSync } from './workspace-layout-sync'
import type { Pane, WorkspaceState } from './workspace-state'

type Options = {
  api: PlatformApi | null
  identityKey: string
  scope: string | null
  streamConnected: boolean
  workspace: WorkspaceState
  apply: (state: WorkspaceState, removed: string[]) => void
  protected: (pane: Pane) => boolean
  toast: ToastApi
}

export function useWorkspaceLayout(options: Options) {
  const { api, identityKey, scope, streamConnected, toast } = options
  const userId = api?.currentUser?.id
  const latest = useRef(options)
  const sync = useRef<ReturnType<typeof startWorkspaceSync> | null>(null)
  useLayoutEffect(() => {
    latest.current = options
    sync.current?.change(options.workspace)
    sync.current?.resume()
  })

  useLayoutEffect(() => {
    if (!api || !scope || !userId || api.identityKey !== identityKey) return
    const id = 'workspace-layout-sync'
    const client = startWorkspaceSync({
      api,
      scope,
      initial: latest.current.workspace,
      apply: (state, removed) => latest.current.apply(state, removed),
      protected: pane => latest.current.protected(pane),
      warning: message => message ? toast.warning(message, { id }) : toast.dismiss(id),
    })
    sync.current = client
    const unsubscribe = subscribeKernelHints(({ hints, reconnect }) => {
      if (reconnect) return client.reconcile()
      for (const hint of hints) {
        if (hint.kind === 'workspace_layout' && hint.id === userId) client.reconcile(hint.seq)
      }
    })
    const refresh = () => client.reconcile()
    const visibility = () => document.hidden ? client.flush() : refresh()
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh() }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', refresh)
    window.addEventListener('pageshow', restore)
    window.addEventListener('pagehide', client.flush)
    return () => {
      client.stop()
      sync.current = null
      unsubscribe()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('online', refresh)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('pagehide', client.flush)
      toast.dismiss(id)
    }
  }, [api, identityKey, scope, userId, toast])

  useEffect(() => {
    if (!api || !scope || streamConnected) return
    const timer = window.setInterval(() => {
      if (!document.hidden) sync.current?.reconcile()
    }, 20000)
    return () => window.clearInterval(timer)
  }, [api, scope, streamConnected])
}
