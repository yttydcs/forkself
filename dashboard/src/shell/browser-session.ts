import type { PlatformApi } from '@/api'

export function reconnectDelay(attempt: number) {
  return Math.min(1_000 * 2 ** attempt, 30_000)
}

export function watchBrowserSession(api: PlatformApi, allowActivity: boolean) {
  let disposed = false
  let attempt = 0
  let retry: number | undefined
  let nextActivity = 0
  const recover = () => {
    if (api.accountBoundary.status === 'failed') void api.recheckAccount()
  }
  const schedule = () => {
    window.clearTimeout(retry)
    const { status } = api.accountBoundary
    if (status === 'failed') retry = window.setTimeout(recover, reconnectDelay(attempt++))
    else if (status !== 'checking') attempt = 0
  }
  const unsubscribe = api.subscribeAccountBoundary(schedule)
  schedule()

  // Polling and reconnects must never keep an unattended browser signed in.
  const activity = (event: Event) => {
    if (!allowActivity || !event.isTrusted || document.visibilityState === 'hidden' || !api.accountVerified) return
    const now = Date.now()
    if (now < nextActivity) return
    nextActivity = now + 15 * 60_000
    void api.reportActivity().catch(() => {
      if (disposed || !api.accountVerified) return
      nextActivity = Date.now() + 60_000
      void api.checkAccountInBackground()
    })
  }
  const verify = (event: Event) => {
    if (document.visibilityState === 'hidden') return
    if (api.accountBoundary.status === 'failed') recover()
    else void api.checkAccountInBackground()
    if (document.hasFocus()) activity(event)
  }
  window.addEventListener('online', recover)
  window.addEventListener('focus', verify)
  window.addEventListener('pageshow', verify)
  document.addEventListener('visibilitychange', verify)
  const inputEvents = ['pointerdown', 'keydown', 'wheel']
  for (const type of inputEvents) window.addEventListener(type, activity, { capture: true, passive: true })
  return () => {
    disposed = true
    unsubscribe()
    window.clearTimeout(retry)
    window.removeEventListener('online', recover)
    window.removeEventListener('focus', verify)
    window.removeEventListener('pageshow', verify)
    document.removeEventListener('visibilitychange', verify)
    for (const type of inputEvents) window.removeEventListener(type, activity, true)
  }
}
